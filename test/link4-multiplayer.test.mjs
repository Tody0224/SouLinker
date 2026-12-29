import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  GBA_KEY_BITS,
  applyButtonToKeymask,
  base64ToUint8,
  decodeInputPacket,
  encodeInputPacket,
  isSeqNewerOrEqual,
  keymaskToButtons,
  uint8ToBase64
} from '../public/js/emulator/link4-protocol.js';
import { Link4HostController } from '../public/js/emulator/link4-host.js';
import { Link4GuestController } from '../public/js/emulator/link4-guest.js';
import createMgbaLink4 from '../public/vendor/mgba/mgba-link4.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(__dirname, '../public/vendor/mgba/mgba-link4.wasm');
const WASM_BINARY = fs.readFileSync(WASM_PATH);

/**
 * Gera uma ROM GBA mínima válida (4 KB) com loop infinito ARM (b .) e header GBA padrão.
 */
function buildMinimalGbaRom() {
  const rom = new Uint8Array(4096);
  // Entrypoint ARM: 0xEAFFFFFE (branch to self)
  rom[0] = 0xfe;
  rom[1] = 0xff;
  rom[2] = 0xff;
  rom[3] = 0xea;
  // Título interno (0xA0..0xAB)
  const title = 'QUETZALTEST ';
  for (let i = 0; i < 12; i++) rom[0xa0 + i] = title.charCodeAt(i);
  // Game code (0xAC..0xAF)
  rom[0xac] = 0x42; // B
  rom[0xad] = 0x50; // P
  rom[0xae] = 0x45; // E
  rom[0xaf] = 0x45; // E
  // Fixed value 0x96 em 0xB2
  rom[0xb2] = 0x96;
  // Complement check (0xBD)
  let chk = 0;
  for (let i = 0xa0; i <= 0xbc; i++) chk = (chk - rom[i]) & 0xff;
  rom[0xbd] = (chk - 0x19) & 0xff;
  return rom;
}

test('link4-protocol: 10-bit GBA keymask, compact binary packets, uint16 seq wrap-around, and base64', () => {
  let mask = 0;
  mask = applyButtonToKeymask(mask, 'A', 'down');
  mask = applyButtonToKeymask(mask, 'Start', 'down');
  mask = applyButtonToKeymask(mask, 'L', 'down');
  assert.equal(mask, GBA_KEY_BITS.A | GBA_KEY_BITS.Start | GBA_KEY_BITS.L);
  assert.deepEqual(keymaskToButtons(mask).sort(), ['A', 'L', 'Start']);

  mask = applyButtonToKeymask(mask, 'Start', 'up');
  assert.equal(mask, GBA_KEY_BITS.A | GBA_KEY_BITS.L);

  const packet = encodeInputPacket(mask, 65530);
  assert.equal(packet.byteLength, 4);
  const decoded = decodeInputPacket(packet.buffer);
  assert.deepEqual(decoded, { keymask: mask, seq: 65530 });

  const jsonDecoded = decodeInputPacket(JSON.stringify({ keymask: GBA_KEY_BITS.B, seq: 42 }));
  assert.deepEqual(jsonDecoded, { keymask: GBA_KEY_BITS.B, seq: 42 });

  // Wrap-around de sequência uint16 (65535 -> 0 é mais recente; 65530 depois de 5 é antigo)
  assert.equal(isSeqNewerOrEqual(0, 65535), true);
  assert.equal(isSeqNewerOrEqual(10, 65530), true);
  assert.equal(isSeqNewerOrEqual(65530, 5), false);

  const raw = new Uint8Array([0, 1, 127, 128, 255, 42]);
  const b64 = uint8ToBase64(raw);
  assert.deepEqual(Array.from(base64ToUint8(b64)), Array.from(raw));
});

test('mgba-link4.wasm: runs 4 linked GBA cores in single-threaded lockstep with runtime detach', async () => {
  const mod = await createMgbaLink4({ wasmBinary: WASM_BINARY });
  const rom = buildMinimalGbaRom();

  assert.equal(mod._sl4_init(4), 1);

  const romPtr = mod._malloc(rom.length);
  assert.ok(romPtr > 0);
  mod.HEAPU8.set(rom, romPtr);

  for (let i = 0; i < 4; i++) {
    const sav = new Uint8Array(32768);
    sav[0] = 0x50 + i;
    const savPtr = mod._malloc(sav.length);
    mod.HEAPU8.set(sav, savPtr);
    const loaded = mod._sl4_load_slot(i, romPtr, rom.length, savPtr, sav.length);
    mod._free(savPtr);
    assert.equal(loaded, 1, `slot ${i} deve carregar com sucesso`);
  }
  mod._free(romPtr);

  assert.equal(mod._sl4_get_attached_count(), 4);
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => mod._sl4_get_assigned_id(i)),
    [0, 1, 2, 3]
  );
  assert.equal(mod._sl4_get_audio_sample_rate(0), 32768);

  // Aplica teclas distintas em cada slot e executa 15 frames lockstep
  mod._sl4_set_keys(0, GBA_KEY_BITS.A);
  mod._sl4_set_keys(1, GBA_KEY_BITS.B);
  mod._sl4_set_keys(2, GBA_KEY_BITS.Up);
  mod._sl4_set_keys(3, GBA_KEY_BITS.Start);

  for (let f = 0; f < 15; f++) {
    const frameNum = mod._sl4_run_frame();
    assert.equal(frameNum, f + 1);
  }

  for (let i = 0; i < 4; i++) {
    const fbPtr = mod._sl4_get_framebuffer_ptr(i);
    assert.ok(fbPtr > 0);
    // Canal alfa RGBA8888 deve estar forçado em 255
    assert.equal(mod.HEAPU8[fbPtr + 3], 255);
    assert.ok(mod._sl4_get_ewram_ptr(i) > 0);
    assert.ok(mod._sl4_get_iwram_ptr(i) > 0);
  }

  // Runtime detach do slot 3 (P4) não trava os outros 3 jogadores
  assert.equal(mod._sl4_detach_slot(3), 1);
  assert.equal(mod._sl4_get_attached_count(), 3);
  for (let f = 0; f < 10; f++) {
    mod._sl4_run_frame();
  }

  mod._sl4_destroy();
  assert.equal(mod._sl4_get_attached_count(), 0);
});

test('Link4HostController + Link4GuestController: 3-player headless lifecycle, remote input ordering, RAM access & detach', async () => {
  const rom = buildMinimalGbaRom();
  const hostSent = [];
  const guestSent = [];

  const host = new Link4HostController({
    moduleFactory: () => createMgbaLink4({ wasmBinary: WASM_BINARY })
  });
  const guest = new Link4GuestController();

  try {
    const started = await host.start({
      sessionId: 'lnk4-unit-test',
      romTitle: 'Pokémon Quetzal',
      romBytes: rom,
      slots: [
        { slot: 1, playerId: 'p1', playerName: 'Ash', isHost: true },
        { slot: 2, playerId: 'p2', playerName: 'Misty', isHost: false },
        { slot: 3, playerId: 'p3', playerName: 'Brock', isHost: false }
      ],
      onSendWs: (msg) => hostSent.push(msg)
    });

    assert.equal(started.attachedCount, 3);
    assert.equal(host.active, true);

    guest.start({
      sessionId: 'lnk4-unit-test',
      roomId: 'room-4p',
      romTitle: 'Pokémon Quetzal',
      yourSlot: 2,
      hostPlayerId: 'p1',
      onSendWs: (msg) => guestSent.push(msg)
    });

    // Guest aperta A e Right -> envia LINK4_GUEST_INPUT via fallback WS (sem RTCDataChannel aberto)
    guest.handleLocalButton('A', 'down');
    guest.handleLocalButton('Right', 'down');
    assert.equal(guestSent.length, 2);
    assert.equal(guestSent[1].type, 'LINK4_GUEST_INPUT');
    assert.equal(guestSent[1].keymask, GBA_KEY_BITS.A | GBA_KEY_BITS.Right);

    // Host aplica input mais recente e ignora pacote atrasado fora de ordem
    host.handleRemoteInput('p2', guestSent[1].keymask, 10);
    host.handleRemoteInput('p2', 0, 5); // pacote antigo deve ser ignorado!
    assert.equal(host._slotByPlayerId.get('p2').keymask, GBA_KEY_BITS.A | GBA_KEY_BITS.Right);

    // Host executa frames e consegue ler EWRAM/IWRAM do Slot 0
    host.handleLocalButton('Start', 'down');
    host.stepFrame();
    host.stepFrame();
    assert.equal(host.frameCount, 2);

    const ewram = host.readMemoryBytes(0x02000000, 16);
    const iwram = host.readMemoryBytes(0x03000000, 16);
    assert.equal(ewram?.length, 16);
    assert.equal(iwram?.length, 16);

    // Guest recebe save sincronizado do Host
    const fakeSaveB64 = uint8ToBase64(new Uint8Array([1, 2, 3, 4]));
    assert.equal(guest.handleSaveReceived(fakeSaveB64), true);
    assert.equal(guest.lastSaveBase64, fakeSaveB64);

    // Detach do P3 mantém Host e P2 ativos
    assert.equal(host.detachGuest('p3'), true);
    assert.equal(host._module._sl4_get_attached_count(), 2);
    host.stepFrame();
    assert.equal(host.frameCount, 3);
  } finally {
    guest.stop();
    host.stop({ exportFinalSaves: false });
  }
});
