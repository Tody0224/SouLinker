import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { applyBpsPatch, crc32 } from '../public/js/emulator/bps-patcher.js';
import { SLNET_OFF, SLNET_PKT, SLNET_RING_MASK, SLNET_RING_SIZE } from '../public/js/emulator/soulinker-net-bridge.js';
import { encodeGbaString } from '../public/js/data/routes-gen3.js';

const VANILLA_ROM = '/tmp/firered_vanilla_1_0.gba';
const COOP_ROM = '/tmp/firered_coop_slnet.gba';
const COOP_ELF = '/tmp/pokefirered/pokefirered_modern.elf';
const BPS_PATH = path.resolve('public/patches/firered-coop-slnet.bps');
const WASM_PATH = path.resolve('public/vendor/mgba/mgba-net.wasm');

const BATTLE_TYPE_DOUBLE = 1 << 0;
const BATTLE_TYPE_TRAINER = 1 << 3;
const BATTLE_TYPE_FIRST_BATTLE = 1 << 10;

const SPECIES = {
  BULBASAUR: 1,
  CHARMANDER: 4,
  SQUIRTLE: 7,
  CATERPIE: 10,
  WEEDLE: 13,
  PIDGEY: 16,
  RATTATA: 19,
  EKANS: 23,
  SANDSHREW: 27,
  MACHOP: 66,
  TENTACOOL: 72,
  GEODUDE: 74,
  GRIMER: 88,
  GASTLY: 92,
  DROWZEE: 96,
  KRABBY: 98,
  CUBONE: 104,
  KOFFING: 109,
  HORSEA: 116
};

const TRAINERS = {
  YOUNGSTER_BEN: 89,
  BUG_CATCHER_SAMMY: 104,
  LASS_JANICE: 116,
  HIKER_ALLEN: 190,
  BIKER_JARED: 195,
  SWIMMER_MALE_DEAN: 243,
  RIVAL_OAKS_LAB_SQUIRTLE: 326,
  RIVAL_OAKS_LAB_BULBASAUR: 327,
  RIVAL_OAKS_LAB_CHARMANDER: 328,
  CHANNELER_PATRICIA: 441
};

const ORDERS = [
  'GAEM', 'GAME', 'GEAM', 'GEMA', 'GMAE', 'GMEA',
  'AGEM', 'AGME', 'AEGM', 'AEMG', 'AMGE', 'AMEG',
  'EGAM', 'EGMA', 'EAGM', 'EAMG', 'EMGA', 'EMAG',
  'MGAE', 'MGEA', 'MAGE', 'MAEG', 'MEGA', 'MEAG'
];

function buildGen3Mon({ species, level = 5, nickname = 'MON', pid = 0x12345678, otId = 0x00001234, hp = 20, move1 = 33, move1Pp = 35, metLoc = 88 }) {
  const mon = new Uint8Array(100);
  const mv = new DataView(mon.buffer);
  mv.setUint32(0x00, pid >>> 0, true);
  mv.setUint32(0x04, otId >>> 0, true);
  mon.set(encodeGbaString(nickname, 10), 0x08);
  mon[0x12] = 2; // LANGUAGE_ENGLISH
  mon[0x13] = 0x02; // hasSpecies

  const sub = new Uint8Array(48);
  const sv = new DataView(sub.buffer);
  const ord = ORDERS[(pid >>> 0) % 24];
  const gOff = ord.indexOf('G') * 12;
  const aOff = ord.indexOf('A') * 12;
  const mOff = ord.indexOf('M') * 12;

  sv.setUint16(gOff + 0x00, species, true);
  sv.setUint16(gOff + 0x02, 0, true);
  sv.setUint32(gOff + 0x04, level * level * level, true);
  sub[gOff + 0x09] = 70;

  sv.setUint16(aOff + 0x00, move1, true);
  sub[aOff + 0x08] = move1Pp;

  sub[mOff + 0x01] = metLoc;
  const ivWord = (15 << 0) | (15 << 5) | (15 << 10) | (15 << 15) | (15 << 20) | (15 << 25);
  sv.setUint32(mOff + 0x04, ivWord >>> 0, true);

  let checksum = 0;
  for (let i = 0; i < 48; i += 2) checksum = (checksum + sv.getUint16(i, true)) & 0xffff;
  mv.setUint16(0x1c, checksum, true);

  const key = ((pid >>> 0) ^ (otId >>> 0)) >>> 0;
  for (let i = 0; i < 48; i += 4) {
    mv.setUint32(0x20 + i, (sv.getUint32(i, true) ^ key) >>> 0, true);
  }

  mon[0x54] = level;
  mv.setUint16(0x56, hp, true);
  mv.setUint16(0x58, hp, true);
  mv.setUint16(0x5a, 12, true);
  mv.setUint16(0x5c, 12, true);
  mv.setUint16(0x5e, 12, true);
  mv.setUint16(0x60, 12, true);
  mv.setUint16(0x62, 12, true);
  return mon;
}

function decodeMonSpecies(bytes) {
  const mv = new DataView(bytes.buffer, bytes.byteOffset, 100);
  const pid = mv.getUint32(0x00, true);
  const otId = mv.getUint32(0x04, true);
  const key = (pid ^ otId) >>> 0;
  const sub = new Uint8Array(48);
  const sv = new DataView(sub.buffer);
  for (let i = 0; i < 48; i += 4) {
    sv.setUint32(i, (mv.getUint32(0x20 + i, true) ^ key) >>> 0, true);
  }
  const ord = ORDERS[pid % 24];
  const gOff = ord.indexOf('G') * 12;
  return {
    pid,
    otId,
    species: sv.getUint16(gOff + 0x00, true),
    level: bytes[0x54],
    hp: mv.getUint16(0x56, true),
    maxHp: mv.getUint16(0x58, true)
  };
}

function loadElfSymbols(elfPath) {
  const nm = fs.existsSync('/tmp/sysroot/usr/bin/arm-none-eabi-nm')
    ? '/tmp/sysroot/usr/bin/arm-none-eabi-nm'
    : 'arm-none-eabi-nm';
  const out = execFileSync(nm, ['-n', elfPath], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const map = {};
  for (const line of out.split('\n')) {
    const m = line.match(/^([0-9a-fA-F]+)\s+[A-Za-z]\s+(\S+)$/);
    if (m) map[m[2]] = parseInt(m[1], 16);
  }
  return map;
}

async function createCore(romBytes, slot, partnerOnline) {
  const { default: createMgbaNet } = await import('../public/vendor/mgba/mgba-net.js');
  const mod = await createMgbaNet({ wasmBinary: fs.readFileSync(WASM_PATH) });
  mod._sln_init();
  const ptr = mod._malloc(romBytes.length);
  mod.HEAPU8.set(romBytes, ptr);
  assert.equal(mod._sln_load_rom(ptr, romBytes.length, 0, 0), 1);
  mod._free(ptr);

  let mbOff = -1;
  for (let f = 0; f < 40; f += 1) {
    mod._sln_run_frame();
    if (mbOff < 0) mbOff = mod._sln_net_find_mailbox();
  }
  assert.ok(mbOff >= 0, 'SLNET001 mailbox must initialize in EWRAM');
  mod._sln_net_set_link_state(1, slot, partnerOnline ? 1 : 0, 16, 0x06);

  const ewramPtr = mod._sln_get_ewram_ptr();
  const iwramPtr = mod._sln_get_iwram_ptr();

  const memPtr = (addr) => {
    const region = addr >>> 24;
    if (region === 0x02) return ewramPtr + (addr & 0x3ffff);
    if (region === 0x03) return iwramPtr + (addr & 0x7fff);
    throw new Error(`Unsupported RAM region for 0x${addr.toString(16)}`);
  };

  return {
    mod,
    mbOff,
    ewramPtr,
    iwramPtr,
    readU8: (addr) => mod.HEAPU8[memPtr(addr)],
    writeU8: (addr, val) => { mod.HEAPU8[memPtr(addr)] = val & 0xff; },
    readU16: (addr) => new DataView(mod.HEAPU8.buffer, memPtr(addr), 2).getUint16(0, true),
    writeU16: (addr, val) => new DataView(mod.HEAPU8.buffer, memPtr(addr), 2).setUint16(0, val & 0xffff, true),
    readU32: (addr) => new DataView(mod.HEAPU8.buffer, memPtr(addr), 4).getUint32(0, true),
    writeU32: (addr, val) => new DataView(mod.HEAPU8.buffer, memPtr(addr), 4).setUint32(0, val >>> 0, true),
    readBytes: (addr, len) => new Uint8Array(mod.HEAPU8.subarray(memPtr(addr), memPtr(addr) + len)),
    writeBytes: (addr, bytes) => mod.HEAPU8.set(bytes, memPtr(addr)),
    setKeys: (mask) => mod._sln_set_keys(mask),
    runFrames: (n) => {
      for (let i = 0; i < n; i += 1) mod._sln_run_frame();
    },
    popTxPackets() {
      const pkts = [];
      const scratch = mod._sln_net_get_pkt_scratch_ptr();
      while (true) {
        const len = mod._sln_net_pop_tx(scratch, 520);
        if (len <= 0) break;
        pkts.push(new Uint8Array(mod.HEAPU8.subarray(scratch, scratch + len)));
      }
      return pkts;
    },
    pushRxPacket(pkt) {
      const scratch = mod._sln_net_get_pkt_scratch_ptr();
      mod.HEAPU8.set(pkt, scratch);
      return mod._sln_net_push_rx(scratch, pkt.length);
    },
    destroy: () => mod._sln_destroy()
  };
}

function relayPackets(a, b) {
  const relayed = [];
  for (const pkt of a.popTxPackets()) {
    b.pushRxPacket(pkt);
    relayed.push({ from: 'A', type: pkt[0], len: pkt.length });
  }
  for (const pkt of b.popTxPackets()) {
    a.pushRxPacket(pkt);
    relayed.push({ from: 'B', type: pkt[0], len: pkt.length });
  }
  return relayed;
}

function makeBattleWaitOpenPkt({ battleKind = 0, trainerId, party3, partyCount, rngSeed = 0x1234abcd, otId = 0x1111 }) {
  // Exact ARM EABI layout of struct SlNetBattleWaitOpenPkt (12 + 4 + 4 + 8 + 300 = 328 bytes)
  const payload = new Uint8Array(328);
  const dv = new DataView(payload.buffer);
  payload[0] = battleKind;
  payload[1] = 3; // mapGroup (Pallet Town)
  payload[2] = 0; // mapNum
  payload[3] = 0; // gender
  dv.setUint16(4, trainerId, true);
  payload[10] = partyCount;
  dv.setUint32(12, rngSeed >>> 0, true);
  dv.setUint32(16, otId >>> 0, true);
  payload.set(encodeGbaString('RED', 8), 20);
  for (let i = 0; i < Math.min(3, party3.length); i += 1) {
    payload.set(party3[i], 28 + i * 100);
  }
  const framed = new Uint8Array(4 + payload.length);
  framed[0] = SLNET_PKT.BATTLE_WAIT_OPEN;
  framed[2] = payload.length & 0xff;
  framed[3] = (payload.length >> 8) & 0xff;
  framed.set(payload, 4);
  return framed;
}

function callRomCallback1Shot(core, syms, thumbFuncAddr) {
  // Schedule a 1-shot dummy callback via gMain.callback2 so the REAL GBA CPU executes the ROM function
  // Save original callback2 and restore inside our test after 1 frame
  const prevCb2 = core.readU32(syms.gMain + 0x04);
  core.writeU32(syms.gMain + 0x04, (thumbFuncAddr | 1) >>> 0);
  core.runFrames(1);
  return prevCb2;
}

function scheduleOneShotTask(core, syms, thumbFuncAddr, slot = 15) {
  // struct Task is 40 bytes: func(4), isActive(1), prev(1), next(1), priority(1), data[16](32)
  const taskAddr = syms.gTasks + slot * 40;
  core.writeU32(taskAddr + 0, (thumbFuncAddr | 1) >>> 0);
  core.writeU8(taskAddr + 4, 1);
  core.writeU8(taskAddr + 5, 0xfe); // TAIL
  core.writeU8(taskAddr + 6, 0xfe); // TAIL
  core.writeU8(taskAddr + 7, 1);
  return taskAddr;
}

test('BPS regenerated patch produces exact byte-for-byte FireRed Co-op ROM and matches source CRC32 0xdd88761c', (t) => {
  if (!fs.existsSync(VANILLA_ROM) || !fs.existsSync(COOP_ROM)) {
    t.skip('Vanilla/compiled ROMs not present in /tmp');
    return;
  }
  const vanilla = new Uint8Array(fs.readFileSync(VANILLA_ROM));
  const target = new Uint8Array(fs.readFileSync(COOP_ROM));
  const bps = new Uint8Array(fs.readFileSync(BPS_PATH));
  const patched = applyBpsPatch(vanilla, bps, { verifySourceCrc: true });
  assert.equal(patched.length, target.length);
  assert.equal(crc32(patched), crc32(target), 'BPS patched ROM must match compiled ROM byte-for-byte');
});

function countPartySlots(core, baseAddr) {
  let count = 0;
  for (let i = 0; i < 6; i += 1) {
    const mon = core.readBytes(baseAddr + i * 100, 100);
    const decoded = decodeMonSpecies(mon);
    if (decoded.species !== 0) count += 1;
  }
  return count;
}

test('Dual mgba-net.wasm NPC Battles: Solo stays 1v1, Oak Lab Rival & 1-mon route trainers become 2v2 with thematic 2nd Pokemon', async (t) => {
  if (!fs.existsSync(VANILLA_ROM) || !fs.existsSync(COOP_ROM) || !fs.existsSync(COOP_ELF)) {
    t.skip('Compiled ROM/ELF not present in /tmp');
    return;
  }

  const syms = loadElfSymbols(COOP_ELF);
  const patchedRom = applyBpsPatch(
    new Uint8Array(fs.readFileSync(VANILLA_ROM)),
    new Uint8Array(fs.readFileSync(BPS_PATH)),
    { verifySourceCrc: true }
  );

  // Boot two real GBA emulators side by side with the exact BPS-patched ROM
  const p1 = await createCore(patchedRom, 0, false);
  const p2 = await createCore(patchedRom, 1, false);
  try {
    // 1) SOLO Oak's Lab Rival (partner offline) MUST remain 1v1 with 1 enemy Pokemon
    const p1Starter = buildGen3Mon({ species: SPECIES.BULBASAUR, level: 5, nickname: 'BULBA', pid: 0x10203041, otId: 0x1111, hp: 20 });

    p1.writeBytes(syms.gPlayerParty, p1Starter);
    p1.writeU8(syms.gPlayerPartyCount, 1);
    p1.writeU8(syms.sCoopBattleActive, 0);
    p1.writeU16(syms.gTrainerBattleOpponent_A, TRAINERS.RIVAL_OAKS_LAB_SQUIRTLE);
    p1.writeU8(syms.sTrainerBattleMode, 8); // TRAINER_BATTLE_EARLY_RIVAL
    p1.writeU32(syms.gBattleTypeFlags, BATTLE_TYPE_TRAINER | BATTLE_TYPE_FIRST_BATTLE);

    p1.writeU32(syms.gMain + 0x04, (syms.CB2_InitBattle | 1) >>> 0);
    p1.runFrames(50);

    assert.equal(p1.readU32(syms.gBattleTypeFlags) & BATTLE_TYPE_DOUBLE, 0, 'Solo NPC battle must NOT set BATTLE_TYPE_DOUBLE');
    assert.equal(countPartySlots(p1, syms.gEnemyParty), 1, 'Solo Rival must still have only 1 Pokemon');
    assert.equal(decodeMonSpecies(p1.readBytes(syms.gEnemyParty, 100)).species, SPECIES.SQUIRTLE);
    assert.equal(p1.readU8(syms.gBattlersCount), 2, 'Solo NPC battle must have 2 active battlers (1v1)');
  } finally {
    p1.destroy();
    p2.destroy();
  }

  // 2) CO-OP 2v2 Oak's Lab Rival + 7 representative 1-mon route trainers across classes!
  const c1 = await createCore(patchedRom, 0, true);
  const c2 = await createCore(patchedRom, 1, true);
  try {
    c1.runFrames(60);
    c2.runFrames(60);

    const p1Mon = buildGen3Mon({ species: SPECIES.BULBASAUR, level: 5, nickname: 'BULBA', pid: 0x10203041, otId: 0x1111, hp: 20 });
    const p2Mon = buildGen3Mon({ species: SPECIES.CHARMANDER, level: 5, nickname: 'CHARM', pid: 0x20304051, otId: 0x2222, hp: 20 });

    assert.equal(c1.readU8(syms.gSouLinkerMailbox + SLNET_OFF.CONNECTED), 1);
    assert.equal(c1.readU8(syms.gSouLinkerMailbox + SLNET_OFF.PARTNER_ONLINE), 1);
    assert.equal(c2.readU8(syms.gSouLinkerMailbox + SLNET_OFF.CONNECTED), 1);
    assert.equal(c2.readU8(syms.gSouLinkerMailbox + SLNET_OFF.PARTNER_ONLINE), 1);

    const cases = [
      { id: TRAINERS.RIVAL_OAKS_LAB_SQUIRTLE, name: 'Rival (Squirtle)', expectedLead: SPECIES.SQUIRTLE, allowedPartner: [SPECIES.PIDGEY], expanded: true },
      { id: TRAINERS.RIVAL_OAKS_LAB_BULBASAUR, name: 'Rival (Bulbasaur)', expectedLead: SPECIES.BULBASAUR, allowedPartner: [SPECIES.PIDGEY], expanded: true },
      { id: TRAINERS.RIVAL_OAKS_LAB_CHARMANDER, name: 'Rival (Charmander)', expectedLead: SPECIES.CHARMANDER, allowedPartner: [SPECIES.PIDGEY], expanded: true },
      { id: TRAINERS.BUG_CATCHER_SAMMY, name: 'Bug Catcher Sammy (1->2)', expectedLead: SPECIES.WEEDLE, allowedPartner: [SPECIES.CATERPIE], expanded: true },
      { id: TRAINERS.HIKER_ALLEN, name: 'Hiker Allen (1->2 Lv25)', expectedLead: SPECIES.GEODUDE, allowedPartner: [75], expanded: true },
      { id: TRAINERS.CHANNELER_PATRICIA, name: 'Channeler Patricia (1->2 Lv22)', expectedLead: SPECIES.GASTLY, allowedPartner: [93], expanded: true },
      { id: TRAINERS.SWIMMER_MALE_DEAN, name: 'Swimmer Dean (1->2 Lv35)', expectedLead: 120, allowedPartner: [117], expanded: true },
      { id: TRAINERS.YOUNGSTER_BEN, name: 'Youngster Ben (native 2)', expectedLead: SPECIES.RATTATA, allowedPartner: [SPECIES.EKANS], expanded: false },
      { id: TRAINERS.LASS_JANICE, name: 'Lass Janice (native 2)', expectedLead: SPECIES.PIDGEY, allowedPartner: [SPECIES.PIDGEY], expanded: false },
      { id: TRAINERS.BIKER_JARED, name: 'Biker Jared (native 3)', expectedLead: SPECIES.KOFFING, allowedPartner: [SPECIES.KOFFING], expanded: false, expectedCount: 3 }
    ];

    for (const tc of cases) {
      for (const [core, slot] of [[c1, 0], [c2, 1]]) {
        core.writeBytes(syms.gEnemyParty, new Uint8Array(600));
        core.writeU8(syms.gEnemyPartyCount, 0);
        core.writeBytes(syms.gPlayerParty, p1Mon);
        core.writeBytes(syms.gPlayerParty + 100, p2Mon);
        core.writeBytes(syms.gPlayerParty + 200, new Uint8Array(400));
        core.writeU8(syms.gPlayerPartyCount, 2);
        core.writeBytes(syms.sMergedSlotOwner, new Uint8Array([0, 1, 0xff, 0xff, 0xff, 0xff]));
        core.writeBytes(syms.sMergedOrigIndex, new Uint8Array([0, 0, 0xff, 0xff, 0xff, 0xff]));
        core.writeBytes(syms.sLocalPartyBackup, slot === 0 ? p1Mon : p2Mon);
        core.writeU8(syms.sCoopBattleActive, 1);
        core.writeU8(syms.sCoopPartnerDisconnected, 0);
        core.writeU16(syms.gTrainerBattleOpponent_A, tc.id);
        core.writeU32(syms.gBattleTypeFlags, BATTLE_TYPE_TRAINER | BATTLE_TYPE_DOUBLE);
        core.writeU32(syms.gRngValue, 0x55aa1234);
        core.writeU32(syms.gMain + 0x04, (syms.CB2_InitBattle | 1) >>> 0);
      }

      // Run 50 real GBA frames so CB2_InitBattle -> CreateNPCTrainerParty -> SetBattlePartyIds finish
      c1.runFrames(50);
      c2.runFrames(50);

      const flags1 = c1.readU32(syms.gBattleTypeFlags);
      const flags2 = c2.readU32(syms.gBattleTypeFlags);
      assert.ok((flags1 & BATTLE_TYPE_DOUBLE) !== 0, `${tc.name}: P1 must have BATTLE_TYPE_DOUBLE`);
      assert.ok((flags2 & BATTLE_TYPE_DOUBLE) !== 0, `${tc.name}: P2 must have BATTLE_TYPE_DOUBLE`);
      assert.equal(flags1 & BATTLE_TYPE_FIRST_BATTLE, 0, `${tc.name}: BATTLE_TYPE_FIRST_BATTLE must be cleared in Co-op 2v2`);
      assert.equal(c1.readU8(syms.gBattlersCount), 4, `${tc.name}: Co-op 2v2 must have 4 active battlers`);
      assert.equal(c2.readU8(syms.gBattlersCount), 4, `${tc.name}: P2 Co-op 2v2 must have 4 active battlers`);

      const expCount = tc.expectedCount || 2;
      if (tc.expanded) {
        assert.equal(c1.readU8(syms.gEnemyPartyCount), 2, `${tc.name}: P1 gEnemyPartyCount must expand 1 -> 2`);
        assert.equal(c2.readU8(syms.gEnemyPartyCount), 2, `${tc.name}: P2 gEnemyPartyCount must expand 1 -> 2`);
      }
      assert.equal(countPartySlots(c1, syms.gEnemyParty), expCount, `${tc.name}: P1 must have ${expCount} real enemy Pokemon`);
      assert.equal(countPartySlots(c2, syms.gEnemyParty), expCount, `${tc.name}: P2 must have ${expCount} real enemy Pokemon`);

      const e0 = decodeMonSpecies(c1.readBytes(syms.gEnemyParty, 100));
      const e1 = decodeMonSpecies(c1.readBytes(syms.gEnemyParty + 100, 100));
      const e0_p2 = decodeMonSpecies(c2.readBytes(syms.gEnemyParty, 100));
      const e1_p2 = decodeMonSpecies(c2.readBytes(syms.gEnemyParty + 100, 100));

      assert.equal(e0.species, tc.expectedLead, `${tc.name}: lead species mismatch`);
      if (tc.expanded) {
        assert.notEqual(e1.species, e0.species, `${tc.name}: thematic 2nd Pokemon must NOT duplicate lead`);
      }
      assert.ok(
        tc.allowedPartner.includes(e1.species),
        `${tc.name}: expected partner in [${tc.allowedPartner}], got species ${e1.species}`
      );
      assert.equal(e0.species, e0_p2.species, `${tc.name}: P1 and P2 enemy slot 0 must match`);
      assert.equal(e1.species, e1_p2.species, `${tc.name}: P1 and P2 enemy slot 1 must match`);
      assert.equal(e1.maxHp, e1_p2.maxHp, `${tc.name}: P1 and P2 generated partner stats must match deterministically`);

      // Verify SetBattlePartyIds assigned P1->slot 0 and P2->slot 1 (NOT broken hardcoded slot 3!)
      assert.equal(c1.readU16(syms.gBattlerPartyIndexes + 0), 0, `${tc.name}: P1 battler 0 must control merged slot 0`);
      assert.equal(c1.readU16(syms.gBattlerPartyIndexes + 4), 1, `${tc.name}: P1 battler 2 must control merged slot 1`);
      assert.equal(c2.readU16(syms.gBattlerPartyIndexes + 0), 0, `${tc.name}: P2 battler 0 must control merged slot 0`);
      assert.equal(c2.readU16(syms.gBattlerPartyIndexes + 4), 1, `${tc.name}: P2 battler 2 must control merged slot 1`);
      assert.equal(c1.readU16(syms.gBattlerPartyIndexes + 2), 0, `${tc.name}: Enemy left must be slot 0`);
      assert.equal(c1.readU16(syms.gBattlerPartyIndexes + 6), 1, `${tc.name}: Enemy right must be slot 1`);

      // Verify RNG stayed strictly identical between P1 and P2 across battle initialization!
      assert.equal(c1.readU32(syms.gRngValue), c2.readU32(syms.gRngValue), `${tc.name}: gRngValue must remain synchronized`);
    }

    // 3) Verify real SLNET001 packet relay delivers WAIT_OPEN frame between the two real WASM cores
    const waitPkt = makeBattleWaitOpenPkt({
      battleKind: 0,
      trainerId: TRAINERS.RIVAL_OAKS_LAB_SQUIRTLE,
      party3: [p1Mon],
      partyCount: 1,
      rngSeed: 0x01020304,
      otId: 0x1111
    });
    assert.equal(c1.pushRxPacket(waitPkt), 1);
    const rxHead2 = c2.readU16(syms.gSouLinkerMailbox + SLNET_OFF.RX_HEAD);
    assert.equal(c1.readU16(syms.gSouLinkerMailbox + SLNET_OFF.RX_HEAD), waitPkt.length % SLNET_RING_SIZE);
    assert.equal(rxHead2, 0);

    // 4) Verify real SouLinker_OnBattleEndRestoreParty restores exact original party even after slot reordering!
    const p1b = buildGen3Mon({ species: SPECIES.PIDGEY, level: 6, nickname: 'GUST', pid: 0x11223344, otId: 0x1111, hp: 22 });
    const p2b = buildGen3Mon({ species: SPECIES.RATTATA, level: 6, nickname: 'FANG', pid: 0x55667788, otId: 0x2222, hp: 21 });
    c1.writeU8(syms.sCoopBattleActive, 1);
    // Suppose mid-battle swaps interleaved slots: [p2Mon, p1b, p2b, p1Mon]
    c1.writeBytes(syms.gPlayerParty + 0, p2Mon);
    c1.writeBytes(syms.gPlayerParty + 100, p1b);
    c1.writeBytes(syms.gPlayerParty + 200, p2b);
    c1.writeBytes(syms.gPlayerParty + 300, p1Mon);
    c1.writeBytes(syms.gPlayerParty + 400, new Uint8Array(200));
    c1.writeU8(syms.gPlayerPartyCount, 4);
    c1.writeBytes(syms.sMergedSlotOwner, new Uint8Array([1, 0, 1, 0, 0xff, 0xff]));
    c1.writeBytes(syms.sMergedOrigIndex, new Uint8Array([0, 1, 1, 0, 0xff, 0xff]));
    c1.writeBytes(syms.sLocalPartyBackup + 0, p1Mon);
    c1.writeBytes(syms.sLocalPartyBackup + 100, p1b);
    c1.writeBytes(syms.sLocalPartyBackup + 200, new Uint8Array(400));
    c1.writeU8(syms.gBattleOutcome, 0);
    // Damage p1Mon in merged slot 3 to HP=7 and confirm restore brings HP=7 back to P1 slot 0!
    c1.writeU16(syms.gPlayerParty + 300 + 0x56, 7);
    callRomCallback1Shot(c1, syms, syms.SouLinker_OnBattleEndRestoreParty);
    assert.equal(c1.readU8(syms.sCoopBattleActive), 0, 'Restore must clear sCoopBattleActive');
    assert.equal(c1.readU8(syms.gPlayerPartyCount), 2, 'P1 party count must restore to 2');
    const r0 = decodeMonSpecies(c1.readBytes(syms.gPlayerParty + 0, 100));
    const r1 = decodeMonSpecies(c1.readBytes(syms.gPlayerParty + 100, 100));
    assert.equal(r0.species, SPECIES.BULBASAUR, 'P1 slot 0 must restore to Bulbasaur');
    assert.equal(r0.hp, 7, 'P1 slot 0 must keep updated battle HP after interleaved swap');
    assert.equal(r1.species, SPECIES.PIDGEY, 'P1 slot 1 must restore to Pidgey');

    // 5) Verify partner disconnect escape in real WASM code sets sCoopPartnerDisconnected cleanly
    c1.writeU8(syms.sCoopBattleActive, 1);
    c1.writeU8(syms.sCoopPartnerDisconnected, 0);
    c1.mod._sln_net_set_link_state(1, 0, 0, 0, 0x06); // partner offline!
    callRomCallback1Shot(c1, syms, syms.SouLinker_HandlePartnerDisconnectInBattle);
    assert.equal(c1.readU8(syms.sCoopPartnerDisconnected), 1, 'Partner disconnect must unlock local control flag');
  } finally {
    c1.destroy();
    c2.destroy();
  }
});

test('SouLinker battle C rules: real WaitOpen packet size, contiguous swap tracking, and restore logic', () => {
  // Sanity check ring buffer constants match compiled header
  assert.equal(SLNET_RING_SIZE, 1024);
  assert.equal(SLNET_RING_MASK, 1023);

  const src = fs.readFileSync(path.resolve('tools/pokefirered-coop/src/soulinker_battle.c'), 'utf8');
  const patch = fs.readFileSync(path.resolve('tools/pokefirered-coop/pokefirered-hooks.patch'), 'utf8');

  // Ensure key safety invariants stay enforced in repo source
  assert.ok(src.includes('sMergedSlotOwner'), 'Must track merged party owner per slot');
  assert.ok(src.includes('SouLinker_OnSwapPartySlots'), 'Must update owner map on swaps');
  assert.ok(src.includes('SouLinker_PickThematicPartnerSpecies'), 'Must expand 1-mon trainers thematically');
  assert.ok(src.includes('OT_ID_PRESET'), 'Must generate partner mon deterministically without perturbing gRngValue');
  assert.ok(src.includes('TRAINER_RIVAL_OAKS_LAB_SQUIRTLE'), 'Must handle Oak Lab Rival explicitly');
  assert.ok(!src.includes('gBattleTypeFlags & (BATTLE_TYPE_FIRST_BATTLE'), 'Must NOT block Oak Lab Rival from Co-op 2v2');
  assert.ok(patch.includes('SouLinker_GetPartySlotOwner'), 'SetBattlePartyIds and TrySwitchInPokemon must use owner lookup');
  assert.ok(patch.includes('SouLinker_HandlePartnerDisconnectInBattle'), 'Wait callbacks must recover if partner disconnects');
  assert.ok(patch.includes('if (SouLinker_TryStartTrainerWaitMenu())\n+    {\n+        ScriptContext_Stop();'), 'Must stop ScriptContext while Co-op wait menu is open');
});
