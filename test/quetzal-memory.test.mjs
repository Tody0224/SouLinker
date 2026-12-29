import test from 'node:test';
import assert from 'node:assert/strict';

import { encodeGbaString } from '../public/js/data/routes-gen3.js';
import { Gen3MemoryMonitor, QUETZAL_OFFSETS } from '../public/js/emulator/gen3-memory.js';
import {
  isValidQuetzalPokemonAt,
  scanEwramInHeap,
  scanGbaMemoryStructInHeap,
  scanSaveBlockPairInHeap
} from '../public/js/emulator/mgba-bridge.js';

/**
 * Monta uma estrutura de 104 bytes de Pokémon da equipe no formato real do Pokémon Quetzal
 * (sem criptografia, espécie em 0x28, HP atual em 0x23, move1 em 0x34, IVs em 0x50, nível em 0x58, stats em 0x5A..0x65).
 */
function buildQuetzalPartyMon({
  pid = 228,
  otId = 0x12345678,
  nickname = 'DREEPY',
  speciesId = 885,
  heldItem = 0,
  move1 = 33,
  ivData = 0x12345678,
  level = 5,
  hp = 19,
  maxHp = 19,
  stats = [12, 10, 14, 11, 10],
  miscFlags = 0x02
} = {}) {
  const buf = new Uint8Array(104);
  const view = new DataView(buf.buffer);
  view.setUint32(0x00, pid >>> 0, true);
  view.setUint32(0x04, otId >>> 0, true);
  buf.set(encodeGbaString(nickname, 10), 0x08);
  buf[0x12] = 2; // EN
  buf[0x13] = miscFlags;
  view.setUint16(0x23, hp, true);
  view.setUint16(0x28, speciesId, true);
  view.setUint16(0x2a, heldItem, true);
  view.setUint16(0x34, move1, true);
  view.setUint32(0x50, ivData >>> 0, true);
  buf[0x57] = 0; // status
  buf[0x58] = level;
  buf[0x59] = 0xff; // mail
  view.setUint16(0x5a, maxHp, true);
  for (let i = 0; i < 5; i++) {
    view.setUint16(0x5c + i * 2, stats[i] || 10, true);
  }
  return buf;
}

function createFakeGbaMemory() {
  const ewram = new Uint8Array(0x40000);
  const iwram = new Uint8Array(0x8000);

  const writeU32 = (arr, off, val) => {
    const dv = new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
    dv.setUint32(off, val >>> 0, true);
  };

  // Offsets reais do Quetzal na IWRAM (0x030052CC) — diferentes do Emerald vanilla (0x03005D8C)
  const sb1Off = 0x024370;
  const sb2Off = 0x023e10;
  const storageOff = 0x027020;

  writeU32(iwram, 0x52cc, 0x02000000 + sb1Off);
  writeU32(iwram, 0x52d0, 0x02000000 + sb2Off);
  writeU32(iwram, 0x52d4, 0x02000000 + storageOff);

  // SaveBlock1 do Quetzal guarda posX/posY/mapGroup/mapNum em +0x470: Littleroot Town (group=0, num=9)
  ewram[sb1Off + 0x470] = 5;
  ewram[sb1Off + 0x472] = 7;
  ewram[sb1Off + 0x474] = 0;
  ewram[sb1Off + 0x475] = 9;

  // SaveBlock2 estilo Quetzal: skin #42, trainerId = 0xCAFEBABE, playTime 1h 23m 45s 12f
  ewram.set(encodeGbaString('TODY', 7), sb2Off);
  ewram[sb2Off + 0x08] = 42;
  writeU32(ewram, sb2Off + 0x0a, 0xcafebabe);
  ewram[sb2Off + 0x10] = 1;
  ewram[sb2Off + 0x14] = 23; // mins
  ewram[sb2Off + 0x15] = 45; // secs (falharia na checagem vanilla opt15 & 0xF0 === 0)
  ewram[sb2Off + 0x16] = 12; // frames
  ewram[storageOff] = 30; // Box #30 (> 13 do Emerald vanilla)

  const bridge = {
    mode: 'WASM',
    isReady: () => true,
    readBytes(addr, len) {
      const region = (addr >>> 24) & 0xff;
      const off = addr & 0x00ffffff;
      if (region === 0x02 && off + len <= ewram.length) return ewram.subarray(off, off + len);
      if (region === 0x03 && off + len <= iwram.length) return iwram.subarray(off, off + len);
      return null;
    },
    writeBytes(addr, data) {
      const region = (addr >>> 24) & 0xff;
      const off = addr & 0x00ffffff;
      if (region === 0x02 && off + data.length <= ewram.length) ewram.set(data, off);
      if (region === 0x03 && off + data.length <= iwram.length) iwram.set(data, off);
    }
  };

  return { ewram, iwram, sb1Off, sb2Off, storageOff, bridge };
}

test('Gen3MemoryMonitor detects randomized Quetzal starter Dreepy (#885) with nickname AAA, assigns current route, avoids PID collisions & preserves playTime', () => {
  const { ewram, sb1Off, sb2Off, bridge } = createFakeGbaMemory();
  const monitor = new Gen3MemoryMonitor(bridge, 'emerald');
  monitor.setRomCatalog({
    header: { isQuetzal: true, isRomHack: true, gameVersion: 'emerald' },
    getSpeciesName: (id) => `Pokémon #${id}` // Simula ROM sem tabela Gen 9 exposta
  });

  // Coloca Dreepy (Gen 8 #885, apelido "AAA", Adamant macho PID=228) no slot 0 do Quetzal (0x020235B8)
  const dreepy = buildQuetzalPartyMon({
    pid: 228,
    otId: 0xcafebabe,
    nickname: 'AAA',
    speciesId: 885,
    ivData: 0x11223344,
    level: 5,
    hp: 19,
    maxHp: 19
  });
  ewram[QUETZAL_OFFSETS.partyCount & 0x3ffff] = 1;
  ewram.set(dreepy, QUETZAL_OFFSETS.partyBase & 0x3ffff);

  // Marca 3 insígnias de Hoenn no offset do Quetzal (bit 7 de 0x14F + bits 0..1 de 0x150)
  ewram[sb1Off + QUETZAL_OFFSETS.badgeOffsetInSb1] = 0x80;
  ewram[sb1Off + QUETZAL_OFFSETS.badgeOffsetInSb1 + 1] = 0x03;

  const captures = [];
  const state1 = monitor.tick({ forceSetMode: true }, {
    onNewCapture: (mon) => captures.push({ ...mon })
  });

  assert.equal(state1.party.length, 1);
  assert.equal(captures.length, 1);
  assert.equal(captures[0].speciesId, 885);
  assert.equal(captures[0].speciesName, 'Dreepy');
  assert.equal(captures[0].nickname, 'AAA');
  assert.equal(captures[0].routeId, 0, 'Dreepy obtido em Littleroot Town deve registrar na rota 0');
  assert.equal(monitor.readBadgeCount(), 3);

  // enforceFastText / enforceSetMode NÃO podem corromper playTimeMinutes/Seconds do Quetzal!
  assert.equal(ewram[sb2Off + 0x14], 23);
  assert.equal(ewram[sb2Off + 0x15], 45);

  // Jogador caminha para Route 101 (sb1 + 0x474: mapGroup=0, mapNum=16) e captura Fuecoco (#909) com o MESMO PID=228
  ewram[sb1Off + 0x474] = 0;
  ewram[sb1Off + 0x475] = 16;

  const fuecoco = buildQuetzalPartyMon({
    pid: 228, // mesmo PID de natureza/gênero do Dreepy!
    otId: 0xcafebabe,
    nickname: 'FUECOCO',
    speciesId: 1217, // ID interno do Fuecoco no Quetzal (mapeia para National Dex #909)
    ivData: 0x09876543,
    level: 4,
    hp: 18,
    maxHp: 18
  });
  ewram[QUETZAL_OFFSETS.partyCount & 0x3ffff] = 2;
  ewram.set(fuecoco, (QUETZAL_OFFSETS.partyBase & 0x3ffff) + 104);

  const state2 = monitor.tick({}, {
    onNewCapture: (mon) => captures.push({ ...mon })
  });

  assert.equal(state2.party.length, 2);
  assert.equal(captures.length, 2, 'Segundo Pokémon com mesmo rawPid mas IVs distintos deve ser detectado');
  assert.equal(captures[1].speciesId, 909);
  assert.equal(captures[1].speciesName, 'Fuecoco');
  assert.equal(captures[1].routeId, 16, 'Captura na Route 101 deve registrar na rota 16');
  assert.equal(state2.party[0].routeId, 0, 'Dreepy mantém sua rota original (Littleroot Town)');
});

test('Gen3MemoryMonitor dynamically locates shifted Quetzal gPlayerParty in EWRAM and ignores gEnemyParty', () => {
  const { ewram, bridge } = createFakeGbaMemory();
  const monitor = new Gen3MemoryMonitor(bridge, 'emerald');
  monitor.setRomCatalog({
    header: { isQuetzal: true, isRomHack: true, gameVersion: 'emerald' },
    getSpeciesName: (id) => (id === 885 ? 'Dreepy' : `Pokémon #${id}`)
  });

  // Coloca um gEnemyParty falso ANTES na EWRAM (com outro OT ID)
  const enemyOff = 0x018000;
  ewram[enemyOff - 3] = 1;
  ewram.set(
    buildQuetzalPartyMon({ pid: 225, otId: 0xdeadbeef, nickname: 'ZIGZAGOON', speciesId: 263, level: 2, hp: 12, maxHp: 12 }),
    enemyOff
  );

  // Coloca gPlayerParty deslocado em 0x02020000 com o OT ID real do jogador (0xCAFEBABE)
  const shiftedOff = 0x020000;
  ewram[shiftedOff - 3] = 1;
  ewram.set(
    buildQuetzalPartyMon({ pid: 228, otId: 0xcafebabe, nickname: 'DREEPY', speciesId: 885, level: 5, hp: 19, maxHp: 19 }),
    shiftedOff
  );

  const party = monitor.readParty();
  assert.equal(party.length, 1);
  assert.equal(party[0].speciesId, 885);
  assert.equal(party[0].speciesName, 'Dreepy');
  assert.equal(party[0].otId, 0xcafebabe);
});

test('mgba-bridge heap scanners locate Quetzal EWRAM + IWRAM with custom skin > 1, playTime >= 16s, Box > 13, and 104-byte Dreepy', () => {
  const { ewram, iwram } = createFakeGbaMemory();
  const dreepy = buildQuetzalPartyMon({ pid: 228, otId: 0xcafebabe, nickname: 'DREEPY', speciesId: 885, level: 5, hp: 19, maxHp: 19 });
  ewram[QUETZAL_OFFSETS.partyCount & 0x3ffff] = 1;
  ewram.set(dreepy, QUETZAL_OFFSETS.partyBase & 0x3ffff);

  const heap = new Uint8Array(0x80000);
  const ewramBase = 0x10000;
  const iwramBase = 0x50000;
  heap.set(ewram, ewramBase);
  heap.set(iwram, iwramBase);

  assert.equal(isValidQuetzalPokemonAt(heap, ewramBase + (QUETZAL_OFFSETS.partyBase & 0x3ffff)), true);

  const ewramHit = scanEwramInHeap(heap, 'emerald', { deep: false, isQuetzal: true });
  assert.equal(ewramHit?.base, ewramBase);

  // Simula struct GBAMemory { bios, wram, iwram, rom } + ROM Quetzal no heap
  const rom = new Uint8Array(0x2000);
  rom[0x04] = 0x24;
  rom.set([0x50, 0x4f, 0x4b, 0x45, 0x4d, 0x4f, 0x4e, 0x20, 0x51, 0x55, 0x45, 0x54], 0xa0); // POKEMON QUET
  rom[0x1005] = 0xab;
  const romBase = 0x60000;
  const structOff = 0x04000;
  heap.set(rom, romBase);
  const dv = new DataView(heap.buffer);
  dv.setUint32(structOff + 0, 0, true); // bios
  dv.setUint32(structOff + 4, ewramBase, true); // wram
  dv.setUint32(structOff + 8, iwramBase, true); // iwram
  dv.setUint32(structOff + 12, romBase, true); // rom

  const exact = scanGbaMemoryStructInHeap(heap, rom);
  assert.equal(exact?.ewramBase, ewramBase);
  assert.equal(exact?.iwramBase, iwramBase);
  assert.equal(exact?.romBase, romBase);
});
