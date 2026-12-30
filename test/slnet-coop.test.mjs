import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { applyBpsPatch, crc32, createBpsPatch } from '../public/js/emulator/bps-patcher.js';
import {
  SLNET_MAGIC,
  SLNET_OFF,
  SLNET_PKT,
  SLNET_RING_MASK,
  SLNET_VERSION,
  SouLinkerNetBridge
} from '../public/js/emulator/soulinker-net-bridge.js';
import { MgbaBridge } from '../public/js/emulator/mgba-bridge.js';

function createMockEwramBridge(mailboxOffset = 0x12000) {
  const ewram = new Uint8Array(256 * 1024);
  for (let i = 0; i < SLNET_MAGIC.length; i += 1) {
    ewram[mailboxOffset + i] = SLNET_MAGIC[i];
  }
  ewram[mailboxOffset + SLNET_OFF.VERSION] = SLNET_VERSION & 0xff;
  ewram[mailboxOffset + SLNET_OFF.VERSION + 1] = (SLNET_VERSION >> 8) & 0xff;

  return {
    ewram,
    mailboxOffset,
    readBytes(addr, len) {
      const off = addr - 0x02000000;
      if (off < 0 || off + len > ewram.length) return null;
      return ewram.subarray(off, off + len);
    },
    writeBytes(addr, bytes) {
      const off = addr - 0x02000000;
      if (off < 0 || off + bytes.length > ewram.length) return;
      ewram.set(bytes, off);
    }
  };
}

test('BPS1 patcher: createBpsPatch + applyBpsPatch round-trip with RLE and CRC32 validation', () => {
  const source = new Uint8Array(4096);
  for (let i = 0; i < source.length; i += 1) source[i] = (i * 31) & 0xff;

  const target = new Uint8Array(source);
  target.fill(0xff, 512, 1024);
  target.set([0xde, 0xad, 0xbe, 0xef, 0x11, 0x22, 0x33, 0x44], 2048);

  const patch = createBpsPatch(source, target, '{"test":true}');
  const applied = applyBpsPatch(source, patch, { verifySourceCrc: true });
  assert.deepEqual(applied, target);

  // Wrong source CRC must throw
  const badSource = new Uint8Array(source);
  badSource[0] ^= 0xff;
  assert.throws(() => applyBpsPatch(badSource, patch, { verifySourceCrc: true }), /ROM base incompatível/i);

  // Corrupted patch CRC must throw
  const badPatch = new Uint8Array(patch);
  badPatch[10] ^= 0x55;
  assert.throws(() => applyBpsPatch(source, badPatch, { verifySourceCrc: true }), /checksum do arquivo de patch/i);
});

test('public/patches/firered-coop-slnet.bps exists, has valid BPS1 CRC32, and targets retail FireRed v1.0 (0xdd88761c)', () => {
  const patchPath = path.resolve('public/patches/firered-coop-slnet.bps');
  assert.ok(fs.existsSync(patchPath), 'firered-coop-slnet.bps deve existir');
  const patch = new Uint8Array(fs.readFileSync(patchPath));
  assert.equal(Buffer.from(patch.subarray(0, 4)).toString('ascii'), 'BPS1');

  const view = new DataView(patch.buffer, patch.byteOffset + patch.length - 12, 12);
  const sourceCrc = view.getUint32(0, true);
  const patchCrc = view.getUint32(8, true);
  assert.equal(sourceCrc, 0xdd88761c, 'Patch deve mirar FireRed (USA) v1.0 retail');
  assert.equal(crc32(patch.subarray(0, patch.length - 4)), patchCrc, 'Patch CRC32 deve ser válido');
});

test('SouLinkerNetBridge: discovers SLNET001 mailbox, syncs poses, and relays wrap-around TX/RX packets', () => {
  const mockA = createMockEwramBridge(0x18000);
  const mockB = createMockEwramBridge(0x22000);
  const posesAtoB = [];
  const pktsAtoB = [];

  const bridgeA = new SouLinkerNetBridge({
    bridge: mockA,
    onSendPose: (pose) => posesAtoB.push(pose),
    onSendPacket: (pkt) => pktsAtoB.push(pkt)
  });
  const bridgeB = new SouLinkerNetBridge({ bridge: mockB });

  bridgeA.setLinkState({ connected: true, localSlot: 0, partnerOnline: true, rttMs: 24 });
  bridgeB.setLinkState({ connected: true, localSlot: 1, partnerOnline: true, rttMs: 24 });

  assert.equal(bridgeA.discoverMailbox(), true);
  assert.equal(bridgeB.discoverMailbox(), true);
  assert.equal(bridgeA.mailboxAddr, 0x02018000);
  assert.equal(bridgeB.mailboxAddr, 0x02022000);

  // ROM A writes localPose (Pallet Town x=10, y=12, facing=south, seq=1)
  const pose = new Uint8Array(16);
  pose[0] = 3; // mapGroup
  pose[1] = 0; // mapNum
  pose[2] = 10;
  pose[4] = 12;
  pose[6] = 1; // facing
  pose[12] = 1; // seq = 1
  mockA.ewram.set(pose, mockA.mailboxOffset + SLNET_OFF.LOCAL_POSE);

  // ROM A writes a TX packet right near the end of the 1024-byte ring buffer to test wrap-around
  const startOff = 1018;
  mockA.ewram[mockA.mailboxOffset + SLNET_OFF.TX_TAIL] = startOff & 0xff;
  mockA.ewram[mockA.mailboxOffset + SLNET_OFF.TX_TAIL + 1] = (startOff >> 8) & 0xff;
  const framed = new Uint8Array([SLNET_PKT.BATTLE_ACTION, 0, 8, 0, 1, 0, 0, 0, 0, 0, 2, 0]);
  for (let i = 0; i < framed.length; i += 1) {
    mockA.ewram[mockA.mailboxOffset + SLNET_OFF.TX_BUF + ((startOff + i) & SLNET_RING_MASK)] = framed[i];
  }
  const endOff = (startOff + framed.length) & SLNET_RING_MASK;
  mockA.ewram[mockA.mailboxOffset + SLNET_OFF.TX_HEAD] = endOff & 0xff;
  mockA.ewram[mockA.mailboxOffset + SLNET_OFF.TX_HEAD + 1] = (endOff >> 8) & 0xff;

  bridgeA.tick(1000);
  assert.equal(posesAtoB.length, 1);
  assert.equal(pktsAtoB.length, 1);
  assert.deepEqual(pktsAtoB[0], framed);

  // Deliver to bridge B and verify partnerPose & RX ring buffer
  assert.equal(bridgeB.receivePartnerPose(posesAtoB[0]), true);
  assert.equal(bridgeB.receivePartnerPacket(pktsAtoB[0]), true);

  assert.deepEqual(
    mockB.ewram.subarray(mockB.mailboxOffset + SLNET_OFF.PARTNER_POSE, mockB.mailboxOffset + SLNET_OFF.PARTNER_POSE + 16),
    pose
  );
  const rxHead = mockB.ewram[mockB.mailboxOffset + SLNET_OFF.RX_HEAD] |
    (mockB.ewram[mockB.mailboxOffset + SLNET_OFF.RX_HEAD + 1] << 8);
  assert.equal(rxHead, framed.length);
  assert.deepEqual(
    mockB.ewram.subarray(mockB.mailboxOffset + SLNET_OFF.RX_BUF, mockB.mailboxOffset + SLNET_OFF.RX_BUF + framed.length),
    framed
  );
});

test('MgbaBridge.safeFsSync serializes overlapping FSSync calls so two never run in flight concurrently', async () => {
  const bridge = new MgbaBridge(null);
  let active = 0;
  let maxActive = 0;
  let totalCalls = 0;
  bridge.module = {
    FSSync() {
      active += 1;
      totalCalls += 1;
      if (active > maxActive) maxActive = active;
      return new Promise((resolve) => {
        setTimeout(() => {
          active -= 1;
          resolve();
        }, 15);
      });
    }
  };

  await Promise.all([bridge.safeFsSync(), bridge.safeFsSync(), bridge.safeFsSync()]);
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(maxActive, 1, 'Nunca pode haver 2 FS.syncfs em paralelo');
  assert.equal(totalCalls, 2, 'Chamadas sobrepostas devem coalescer em apenas 1 sync adicional');
});

test('mgba-net.wasm single-core runtime boots compiled FireRed Co-op ROM and exposes live SLNET001 mailbox', async () => {
  const wasmPath = path.resolve('public/vendor/mgba/mgba-net.wasm');
  assert.ok(fs.existsSync(wasmPath), 'mgba-net.wasm deve existir');
  const { default: createMgbaNet } = await import('../public/vendor/mgba/mgba-net.js');
  const mod = await createMgbaNet({ wasmBinary: fs.readFileSync(wasmPath) });

  assert.equal(typeof mod._sln_init, 'function');
  assert.equal(typeof mod._sln_net_find_mailbox, 'function');
  assert.equal(typeof mod._sln_net_pop_tx, 'function');
  assert.equal(typeof mod._sln_net_push_rx, 'function');

  const compiledRomPath = '/tmp/firered_coop_slnet.gba';
  if (fs.existsSync(compiledRomPath)) {
    const rom = fs.readFileSync(compiledRomPath);
    mod._sln_init();
    const ptr = mod._malloc(rom.length);
    mod.HEAPU8.set(rom, ptr);
    assert.equal(mod._sln_load_rom(ptr, rom.length, 0, 0), 1);
    mod._free(ptr);

    let mbOff = -1;
    for (let f = 0; f < 30; f += 1) {
      mod._sln_run_frame();
      if (mbOff < 0) mbOff = mod._sln_net_find_mailbox();
    }
    assert.ok(mbOff >= 0, 'ROM FireRed Co-op deve inicializar gSouLinkerMailbox (SLNET001) na EWRAM');
    assert.equal(mod._sln_net_set_link_state(1, 0, 1, 18, 0x06), 1);

    const ewramPtr = mod._sln_get_ewram_ptr();
    const view = new DataView(mod.HEAPU8.buffer, ewramPtr + mbOff, 64);
    assert.equal(view.getUint16(SLNET_OFF.VERSION, true), SLNET_VERSION);
    assert.equal(view.getUint8(SLNET_OFF.CONNECTED), 1);
    assert.equal(view.getUint8(SLNET_OFF.PARTNER_ONLINE), 1);
    assert.equal(view.getUint16(SLNET_OFF.ROM_CAPS, true), 7);
    assert.ok(view.getUint32(SLNET_OFF.FRAME_COUNTER, true) >= 10);
  }
  mod._sln_destroy();
});
