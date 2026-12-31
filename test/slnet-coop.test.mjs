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

test('FireRed city items catalog & Gen3MemoryMonitor firered_slnet live SaveBlock1 flags reader', async () => {
  const {
    FIRERED_MAP_META,
    FIRERED_SECTION_ITEMS,
    formatRelativeItemPosition,
    getFireRedLocationItems
  } = await import('../public/js/data/firered-map-items.js');
  const { GEN3_OFFSETS, Gen3MemoryMonitor } = await import('../public/js/emulator/gen3-memory.js');

  assert.ok(Object.keys(FIRERED_MAP_META).length >= 400, 'Deve mapear todos os mapas do FireRed');
  assert.ok(Object.keys(FIRERED_SECTION_ITEMS).length >= 60, 'Deve agrupar cidades/rotas/cavernas');

  // Viridian City (group 3, num 1): ground Potion (flag 461), Gym hidden Macho Brace (flag 1189), Viridian Mart
  const viridian = getFireRedLocationItems(3, 1);
  assert.equal(viridian.sectionName, 'Viridian City');
  assert.ok(viridian.ground.some((i) => i.item === 'Potion' && i.flag === 461));
  assert.ok(viridian.hidden.some((i) => i.item === 'Macho Brace' && i.flag === 1189 && i.underfoot === true));
  assert.ok(viridian.shops.some((s) => s.label === 'Viridian City Mart' && s.items.some((x) => x.item === 'Poké Ball' && x.price === 200)));

  // Celadon City (group 3, num 6): Dept Store shops
  const celadon = getFireRedLocationItems(3, 6);
  assert.ok(celadon.shops.length >= 5, 'Celadon deve listar todos os balcões da Dept. Store');

  // Compass relative direction helper
  assert.deepEqual(formatRelativeItemPosition(10, 10, 10, 10).label, 'No seu tile!');
  assert.equal(formatRelativeItemPosition(10, 10, 10, 9).arrow, '↑');
  assert.equal(formatRelativeItemPosition(10, 10, 15, 6).arrow, '↗');
  assert.equal(formatRelativeItemPosition(10, 10, 15, 6).dist, 9);

  // Live SaveBlock1.flags bit checking on firered_slnet RAM profile
  const ewram = new Uint8Array(256 * 1024);
  const iwram = new Uint8Array(32 * 1024);
  const sb1Off = 0x10000;
  const sb1Addr = 0x02000000 + sb1Off;
  const sb1PtrOff = GEN3_OFFSETS.firered_slnet.saveBlock1Ptr - 0x03000000;
  new DataView(iwram.buffer).setUint32(sb1PtrOff, sb1Addr, true);

  const mockBridge = {
    isReady: () => true,
    readBytes(addr, len) {
      if ((addr >>> 24) === 0x02) return ewram.subarray(addr & 0x3ffff, (addr & 0x3ffff) + len);
      if ((addr >>> 24) === 0x03) return iwram.subarray(addr & 0x7fff, (addr & 0x7fff) + len);
      return null;
    }
  };
  const mon = new Gen3MemoryMonitor(mockBridge, 'firered_slnet');
  assert.equal(mon.isFlagSet(461), false);
  assert.equal(mon.isFlagSet(1189), false);

  // Set Viridian Potion (461) and Hidden Macho Brace (1189) flags in SaveBlock1.flags (+0x0EE0)
  const flagsBase = sb1Off + GEN3_OFFSETS.firered_slnet.flagsOffset;
  ewram[flagsBase + (461 >> 3)] |= 1 << (461 & 7);
  ewram[flagsBase + (1189 >> 3)] |= 1 << (1189 & 7);

  const fb = mon.readSaveFlagsBlock();
  assert.ok(fb && fb.length === 288);
  assert.equal(mon.isFlagSet(461, fb), true);
  assert.equal(mon.isFlagSet(1189, fb), true);
  assert.equal(mon.isFlagSet(462, fb), false);

  // Live SaveBlock1.vars u16 reading on firered_slnet (+0x1000, VARS_START = 0x4000)
  const varsBase = sb1Off + GEN3_OFFSETS.firered_slnet.varsOffset;
  const daisyVarId = 0x4058; // VAR_MAP_SCENE_PALLET_TOWN_RIVALS_HOUSE
  assert.equal(mon.getVar(daisyVarId), 0);
  ewram[varsBase + (daisyVarId - 0x4000) * 2] = 2;
  const vb = mon.readSaveVarsBlock();
  assert.ok(vb && vb.length === 512);
  assert.equal(mon.getVar(daisyVarId, vb), 2);

  // Oak's Lab starter Poké Balls & other non-item Poké Balls must NOT appear as ground items,
  // while Pallet Town NPC gifts (Daisy Town Map + Prof. Oak 5 Poké Balls) MUST be tracked
  const pallet = getFireRedLocationItems(3, 0);
  assert.equal(pallet.sectionName, 'Pallet Town');
  assert.equal(pallet.ground.length, 0, 'Pallet Town / Oak Lab não deve listar as Poké Balls dos iniciais como itens de chão');
  const daisyGift = pallet.npcs.find((n) => n.npc === 'Daisy' && n.item === 'Town Map');
  assert.ok(daisyGift && daisyGift.x === 5 && daisyGift.y === 4 && daisyGift.var === 0x4058 && daisyGift.varMin === 2);
  const oakGift = pallet.npcs.find((n) => n.npc === 'Prof. Oak' && n.item === 'Poké Ball' && n.qty === 5);
  assert.ok(oakGift && oakGift.flag === 0x829);

  // Celadon Thirsty Girl 3 TMs & exact TM move names from sTMHMMoves[]
  assert.ok(celadon.npcs.some((n) => n.npc === 'Garota com Sede' && n.item === 'TM16 (Light Screen)'));
  assert.ok(celadon.npcs.some((n) => n.npc === 'Garota com Sede' && n.item === 'TM20 (Safeguard)'));
  assert.ok(celadon.npcs.some((n) => n.npc === 'Garota com Sede' && n.item === 'TM33 (Reflect)'));
  assert.ok(celadon.npcs.some((n) => n.npc === 'Erika' && n.item === 'TM19 (Giga Drain)'));
  assert.ok(viridian.npcs.some((n) => n.npc === 'Giovanni' && n.item === 'TM26 (Earthquake)'));

  // Every extracted NPC gift must have either a SaveBlock1 flag or var tracker
  const allNpcs = Object.values(FIRERED_SECTION_ITEMS).flatMap((s) => s.npcs || []);
  assert.ok(allNpcs.length >= 45, 'Deve extrair todos os NPCs que dão itens em Kanto/Sevii');
  assert.equal(allNpcs.filter((n) => n.flag == null && n.var == null).length, 0, 'Todo NPC presenteador deve ter flag ou var rastreável');

  // In-game trades (9), move tutors (16), utility services (9), static/legendary encounters (9), and Game Corner Coin shops
  const allTrades = Object.values(FIRERED_SECTION_ITEMS).flatMap((s) => s.trades || []);
  const allTutors = Object.values(FIRERED_SECTION_ITEMS).flatMap((s) => s.tutors || []);
  const allServices = Object.values(FIRERED_SECTION_ITEMS).flatMap((s) => s.services || []);
  const allStatics = Object.values(FIRERED_SECTION_ITEMS).flatMap((s) => s.statics || []);
  assert.equal(allTrades.length, 9, 'FireRed deve conter todas as 9 trocas com NPCs');
  assert.equal(allTrades.filter((t) => t.flag == null).length, 0, 'Toda troca deve ter FLAG_DID_*_TRADE');
  assert.ok(allTrades.some((t) => t.give === 'Spearow' && t.receive === "Farfetch'd" && t.heldItem === 'Stick'));

  assert.equal(allTutors.length, 16, 'FireRed deve conter todos os 16 Move Tutors');
  assert.equal(allTutors.filter((t) => t.flag == null).length, 0, 'Todo Move Tutor deve ter flag de uso');
  assert.ok(allTutors.some((t) => t.move === 'Rock Slide') && allTutors.some((t) => t.move === 'Dream Eater'));

  assert.ok(allServices.length >= 9, 'Deve listar serviços (Move Deleter, Move Relearner, Name Rater, Day-Care, Fósseis, etc.)');
  assert.ok(allServices.some((s) => s.npc === 'Move Deleter') && allServices.some((s) => s.npc === 'Move Relearner'));
  assert.ok(celadon.shops.some((s) => s.currency === 'coins' && s.items.some((x) => x.item === 'TM24 (Thunderbolt)' && x.price === 4000)));

  assert.equal(allStatics.length, 9, 'Deve listar os 9 encontros fixos e lendários');
  assert.equal(allStatics.filter((st) => st.flag == null).length, 0, 'Todo encontro fixo/lendário deve ter FLAG_HIDE_*');
  assert.ok(allStatics.some((st) => st.species === 'Zapdos' && st.legendary) && allStatics.some((st) => st.species === 'Snorlax' && st.level === 30));

  // Rocket Hideout B4F key items (Silph Scope, Lift Key) must remain cleanly named
  const hideout = getFireRedLocationItems(1, 45);
  assert.ok(hideout.ground.some((i) => i.item === 'Silph Scope'), 'Silph Scope deve permanecer nos itens do Rocket Hideout');
  assert.ok(hideout.ground.some((i) => i.item === 'Lift Key'), 'Lift Key deve permanecer nos itens do Rocket Hideout');

  // UI contract
  const html = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.resolve('public/js/app.js'), 'utf8');
  assert.ok(html.includes('data-right-tab="items"'));
  assert.ok(html.includes('data-right-tab="stats"'));
  assert.ok(appJs.includes('firered-items-panel'));
  assert.ok(appJs.includes('items-radar'));
  assert.ok(
    appJs.includes('data-radar-kind="service"') &&
      appJs.includes('data-radar-kind="static"') &&
      appJs.includes("id: 'trade'") &&
      appJs.includes("id: 'tutor'")
  );
  assert.ok(appJs.includes('facingAngle') && appJs.includes('prevFacing !== pose.facing'));
  assert.ok(appJs.includes('eviv-stats-panel'));
});

test('FireRed Co-op SLNET ROM: auto-selects firered_slnet layout, detects Squirtle BUBS capture in Pallet Town (route 88), and decodes exact EVs, IVs, and Quiet nature', async () => {
  const { GEN3_OFFSETS, Gen3MemoryMonitor } = await import('../public/js/emulator/gen3-memory.js');
  const { getRoutesForGame } = await import('../public/js/data/routes-gen3.js');
  const { encodeGbaString } = await import('../public/js/data/routes-gen3.js');
  const { hasSlNetMailboxInEwram, isFireRedSlNetRom } = await import('../public/js/emulator/mgba-bridge.js');

  // Verify Kanto routes resolve for firered_slnet
  const kantoRoutes = getRoutesForGame('firered_slnet');
  const pallet = kantoRoutes.find((r) => r.id === 88);
  assert.ok(pallet && /Pallet Town/i.test(pallet.name), 'firered_slnet deve resolver rotas de Kanto (Pallet Town = 88)');

  // Build authentic encrypted Gen 3 100-byte Squirtle ("BUBS", Lv5, Quiet nature, Pallet Town = 88)
  const pid = 17 + 25 * 24 * 7; // pid % 25 === 17 (Quiet), pid % 24 === 17 ('EMAG' -> E=0, M=1, A=2, G=3)
  assert.equal(pid % 25, 17);
  const otId = 29372;
  const mon = new Uint8Array(100);
  const mv = new DataView(mon.buffer);
  mv.setUint32(0x00, pid, true);
  mv.setUint32(0x04, otId, true);
  mon.set(encodeGbaString('BUBS', 10), 0x08);
  mon[0x12] = 2; // EN
  mon[0x13] = 0x02; // hasSpecies = 1, isBadEgg = 0

  const sub = new Uint8Array(48);
  const sv = new DataView(sub.buffer);
  const orders = [
    'GAEM', 'GAME', 'GEAM', 'GEMA', 'GMAE', 'GMEA',
    'AGEM', 'AGME', 'AEGM', 'AEMG', 'AMGE', 'AMEG',
    'EGAM', 'EGMA', 'EAGM', 'EAMG', 'EMGA', 'EMAG',
    'MGAE', 'MGEA', 'MAGE', 'MAEG', 'MEGA', 'MEAG'
  ];
  const ord = orders[pid % 24];
  const gOff = ord.indexOf('G') * 12;
  const eOff = ord.indexOf('E') * 12;
  const mOff = ord.indexOf('M') * 12;

  // Growth: Squirtle (internal species 7), heldItem 0, exp 135, friendship 70
  sv.setUint16(gOff + 0x00, 7, true);
  sv.setUint16(gOff + 0x02, 0, true);
  sv.setUint32(gOff + 0x04, 135, true);
  sub[gOff + 0x09] = 70;

  // EVs: HP=4, Atk=0, Def=0, Spd=252, SpA=252, SpD=0
  sub[eOff + 0x00] = 4;
  sub[eOff + 0x01] = 0;
  sub[eOff + 0x02] = 0;
  sub[eOff + 0x03] = 252;
  sub[eOff + 0x04] = 252;
  sub[eOff + 0x05] = 0;

  // Misc: metLocation = 88 (Pallet Town), IVs = HP 31, Atk 12, Def 28, Spd 5, SpA 31, SpD 20
  sub[mOff + 0x01] = 88;
  const ivWord = (31 << 0) | (12 << 5) | (28 << 10) | (5 << 15) | (31 << 20) | (20 << 25);
  sv.setUint32(mOff + 0x04, ivWord >>> 0, true);

  let checksum = 0;
  for (let i = 0; i < 48; i += 2) checksum = (checksum + sv.getUint16(i, true)) & 0xffff;
  mv.setUint16(0x1c, checksum, true);

  const key = (pid ^ otId) >>> 0;
  for (let i = 0; i < 48; i += 4) {
    mv.setUint32(0x20 + i, (sv.getUint32(i, true) ^ key) >>> 0, true);
  }
  mon[0x54] = 5; // level
  mv.setUint16(0x56, 20, true); // hp
  mv.setUint16(0x58, 20, true); // maxHp
  mv.setUint16(0x5a, 10, true); // atk
  mv.setUint16(0x5c, 12, true); // def
  mv.setUint16(0x5e, 9, true);  // spd
  mv.setUint16(0x60, 13, true); // spAtk
  mv.setUint16(0x62, 12, true); // spDef

  // Simulate Emscripten heap containing struct GBAMemory + EWRAM (with SLNET001 + Squirtle) + IWRAM + FireRed SLNET ROM
  const heap = new Uint8Array(1024 * 1024 * 4);
  const hv = new DataView(heap.buffer);
  const biosBase = 0x10000;
  const ewramBase = 0x40000;
  const iwramBase = 0x90000;
  const romBase = 0x100000;
  const romBytes = new Uint8Array(0x200000);
  romBytes.set(Buffer.from('POKEMON FIREBPRE01', 'ascii'), 0xa0);
  romBytes.set(Buffer.from('SLNET001', 'ascii'), 0x12000);
  assert.equal(isFireRedSlNetRom(romBytes), true);
  heap.set(romBytes, romBase);

  // Place struct GBAMemory { bios, wram, iwram, rom } at 0x2000
  hv.setUint32(0x2000, biosBase, true);
  hv.setUint32(0x2004, ewramBase, true);
  hv.setUint32(0x2008, iwramBase, true);
  hv.setUint32(0x200c, romBase, true);

  // Write SLNET001 mailbox at EWRAM + 0x3C484 and Squirtle at EWRAM + 0x39854 (firered_slnet offsets!)
  heap.set(Buffer.from('SLNET001', 'ascii'), ewramBase + 0x3c484);
  hv.setUint16(ewramBase + 0x3c484 + 8, 1, true);
  assert.equal(hasSlNetMailboxInEwram(heap, ewramBase), true);

  heap[ewramBase + (GEN3_OFFSETS.firered_slnet.partyCount & 0x3ffff)] = 1;
  heap.set(mon, ewramBase + (GEN3_OFFSETS.firered_slnet.partyBase & 0x3ffff));

  const bridge = new MgbaBridge(null, { preferredGameVersion: 'firered' });
  bridge.mode = 'WASM';
  bridge.romLoaded = true;
  bridge._lastRomBytes = romBytes;
  bridge.module = { HEAPU8: heap };
  bridge.scanHeapRegions();

  assert.equal(bridge.detectedLayout?.version, 'firered_slnet', 'scanHeapRegions deve auto-selecionar firered_slnet mesmo se preferredGameVersion era firered');

  const monitor = new Gen3MemoryMonitor(bridge, bridge.detectedLayout.version);
  const captures = [];
  monitor.tick({}, { onNewCapture: (m) => captures.push(m) });

  assert.equal(captures.length, 1, 'Squirtle BUBS deve disparar onNewCapture imediatamente');
  assert.equal(captures[0].speciesId, 7);
  assert.equal(captures[0].speciesName, 'Squirtle');
  assert.equal(captures[0].nickname, 'BUBS');
  assert.equal(captures[0].routeId, 88);
  assert.equal(captures[0].nature.name, 'Quiet');
  assert.equal(captures[0].nature.up, 'spAtk');
  assert.equal(captures[0].nature.down, 'spd');
  assert.deepEqual(captures[0].ivs, { hp: 31, atk: 12, def: 28, spd: 5, spAtk: 31, spDef: 20 });
  assert.equal(captures[0].ivTotal, 127);
  assert.deepEqual(captures[0].evs, { hp: 4, atk: 0, def: 0, spd: 252, spAtk: 252, spDef: 0 });
  assert.equal(captures[0].evTotal, 508);
  assert.equal(captures[0].stats.spAtk, 13);
});

test('SouLinkerNetBridge.getLocalPose + Gen3MemoryMonitor firered_slnet alternate SaveBlock1 fallback keep item radar & pose alive', async () => {
  const { Gen3MemoryMonitor } = await import('../public/js/emulator/gen3-memory.js');
  const { scanIwramInHeap, GEN3_EWRAM_LAYOUTS } = await import('../public/js/emulator/mgba-bridge.js');

  // 1) SouLinkerNetBridge exposes localPose directly from SLNET_OFF.LOCAL_POSE in EWRAM
  const mock = createMockEwramBridge(0x3c484);
  const net = new SouLinkerNetBridge({ bridge: mock });
  assert.equal(net.discoverMailbox(), true);
  assert.equal(net.getLocalPose(), null, 'Pose zerada antes de iniciar jogo deve permanecer null');

  const pose = new Uint8Array(16);
  pose[0] = 3; // mapGroup (Kanto cities/routes)
  pose[1] = 1; // mapNum (Viridian City)
  pose[2] = 17; // x = 17
  pose[4] = 8; // y = 8
  pose[6] = 4; // facing = right
  pose[8] = 1; // gender = 1
  pose[9] = 0; // state = overworld
  pose[12] = 5; // seq = 5
  pose[14] = 1; // flags: moving
  mock.ewram.set(pose, mock.mailboxOffset + SLNET_OFF.LOCAL_POSE);

  net.tick(2000);
  const slPose = net.getLocalPose();
  assert.ok(slPose);
  assert.equal(slPose.mapGroup, 3);
  assert.equal(slPose.mapNum, 1);
  assert.equal(slPose.x, 17);
  assert.equal(slPose.y, 8);
  assert.equal(slPose.facing, 'right');
  assert.equal(slPose.moving, true);
  assert.equal(slPose.gender, 1);

  // 2) Gen3MemoryMonitor resolves SaveBlock1/SaveBlock2 even when ROM places pointers at 0x03006F94 instead of 0x03006E58
  const ewram = new Uint8Array(256 * 1024);
  const iwram = new Uint8Array(32 * 1024);
  const sb1Off = 0x10000;
  const sb2Off = 0x14000;
  const storOff = 0x18000;
  const dvIwram = new DataView(iwram.buffer);
  // Leave 0x03006E58 as 0, write pointers at 0x03006F94 (matching GEN3_EWRAM_LAYOUTS.firered_slnet)
  dvIwram.setUint32(0x6f94, 0x02000000 + sb1Off, true);
  dvIwram.setUint32(0x6f98, 0x02000000 + sb2Off, true);
  dvIwram.setUint32(0x6f9c, 0x02000000 + storOff, true);

  // Populate SaveBlock1 Viridian City (3:1, X:17 Y:8) + SaveBlock2 options/TID
  const dvEwram = new DataView(ewram.buffer);
  dvEwram.setInt16(sb1Off + 0x00, 17, true);
  dvEwram.setInt16(sb1Off + 0x02, 8, true);
  ewram[sb1Off + 0x04] = 3;
  ewram[sb1Off + 0x05] = 1;
  ewram[sb1Off + 0x0ee0 + (461 >> 3)] |= 1 << (461 & 7);
  ewram[sb2Off + 0x00] = 0xbb; // playerName non-empty
  dvEwram.setUint32(sb2Off + 0x0a, 0x12345678, true);
  ewram[sb2Off + 0x14] = 0x02; // FAST text

  const memBridge = {
    isReady: () => true,
    readBytes(addr, len) {
      if ((addr >>> 24) === 0x02) return ewram.subarray(addr & 0x3ffff, (addr & 0x3ffff) + len);
      if ((addr >>> 24) === 0x03) return iwram.subarray(addr & 0x7fff, (addr & 0x7fff) + len);
      return null;
    }
  };
  const mon = new Gen3MemoryMonitor(memBridge, 'firered_slnet');
  const resolvedPose = mon.readPlayerPose();
  assert.ok(resolvedPose, 'readPlayerPose deve resolver SaveBlock1 em 0x03006F94 mesmo com 0x03006E58 zerado');
  assert.equal(resolvedPose.mapGroup, 3);
  assert.equal(resolvedPose.mapNum, 1);
  assert.equal(resolvedPose.x, 17);
  assert.equal(resolvedPose.y, 8);
  assert.equal(mon.isFlagSet(461), true, 'readSaveFlagsBlock também deve resolver via fallback 0x03006F94');

  // 3) scanIwramInHeap finds firered_slnet IWRAM even when pointers are at altSb1PtrOffs (0x006E58)
  const iwramAlt = new Uint8Array(32 * 1024);
  const dvAlt = new DataView(iwramAlt.buffer);
  dvAlt.setUint32(0x6e58, 0x02000000 + sb1Off, true);
  dvAlt.setUint32(0x6e5c, 0x02000000 + sb2Off, true);
  dvAlt.setUint32(0x6e60, 0x02000000 + storOff, true);
  const heap = new Uint8Array(512 * 1024);
  heap.set(ewram, 0x20000);
  heap.set(iwramAlt, 0x60000); // adjacent ewramBase + 0x40000
  const slLayout = GEN3_EWRAM_LAYOUTS.find((l) => l.version === 'firered_slnet');
  const foundIwram = scanIwramInHeap(heap, 0x20000, slLayout, { deep: false });
  assert.equal(foundIwram, 0x60000, 'scanIwramInHeap deve localizar IWRAM tanto em 0x006F94 quanto em 0x006E58');
});

test('readCurrentRouteId e mapCoordsToRouteId acompanham rota atual em FireRed SLNET e interiores', async () => {
  const { Gen3MemoryMonitor } = await import('../public/js/emulator/gen3-memory.js');
  const { mapCoordsToRouteId } = await import('../public/js/data/routes-gen3.js');

  assert.equal(mapCoordsToRouteId('firered', 5, 4), 89, 'Centro Pokémon de Viridian (5:4) deve mapear para Viridian City (89)');
  assert.equal(mapCoordsToRouteId('firered_slnet', 4, 3), 88, 'Lab do Prof. Oak (4:3) deve mapear para Pallet Town (88)');
  assert.equal(mapCoordsToRouteId('firered', 15, 0), 102, 'Portão de Viridian Forest (15:0) deve mapear para Route 2 (102)');

  const ewram = new Uint8Array(256 * 1024);
  const iwram = new Uint8Array(32 * 1024);
  const sb1Off = 0x10000;
  const sb2Off = 0x14000;
  const storOff = 0x18000;
  const dvIwram = new DataView(iwram.buffer);
  dvIwram.setUint32(0x6f94, 0x02000000 + sb1Off, true);
  dvIwram.setUint32(0x6f98, 0x02000000 + sb2Off, true);
  dvIwram.setUint32(0x6f9c, 0x02000000 + storOff, true);

  const memBridge = {
    isReady: () => true,
    readBytes(addr, len) {
      if ((addr >>> 24) === 0x02) return ewram.subarray(addr & 0x3ffff, (addr & 0x3ffff) + len);
      if ((addr >>> 24) === 0x03) return iwram.subarray(addr & 0x7fff, (addr & 0x7fff) + len);
      return null;
    }
  };

  const mon = new Gen3MemoryMonitor(memBridge, 'firered_slnet');

  // Personagem na Route 2 (3:20 -> routeId 102)
  ewram[sb1Off + 0x04] = 3;
  ewram[sb1Off + 0x05] = 20;
  assert.equal(mon.readCurrentRouteId(), 102, 'readCurrentRouteId deve detectar Route 2 (102) via fallback 0x03006F94');

  // Personagem entra no Centro Pokémon de Viridian (5:4 -> routeId 89)
  ewram[sb1Off + 0x04] = 5;
  ewram[sb1Off + 0x05] = 4;
  assert.equal(mon.readCurrentRouteId(), 89, 'readCurrentRouteId deve manter Viridian City (89) dentro do Centro Pokémon');
});

test('Gen3MemoryMonitor.releasePokemon bloqueia alteração da party em combate e protege último mon próprio no Co-op', async () => {
  const { GEN3_OFFSETS, Gen3MemoryMonitor } = await import('../public/js/emulator/gen3-memory.js');
  const { encodeGbaString } = await import('../public/js/data/routes-gen3.js');

  const buildPartyMon = ({ pid, otId = 12345, speciesId = 7, metLocation = 88, hp = 15, maxHp = 20 }) => {
    const mon = new Uint8Array(100);
    const mv = new DataView(mon.buffer);
    mv.setUint32(0x00, pid, true);
    mv.setUint32(0x04, otId, true);
    mon.set(encodeGbaString('MON', 10), 0x08);
    mon[0x12] = 2;
    mon[0x13] = 0x02;
    const sub = new Uint8Array(48);
    const sv = new DataView(sub.buffer);
    const orders = [
      'GAEM', 'GAME', 'GEAM', 'GEMA', 'GMAE', 'GMEA',
      'AGEM', 'AGME', 'AEGM', 'AEMG', 'AMGE', 'AMEG',
      'EGAM', 'EGMA', 'EAGM', 'EAMG', 'EMGA', 'EMAG',
      'MGAE', 'MGEA', 'MAGE', 'MAEG', 'MEGA', 'MEAG'
    ];
    const ord = orders[pid % 24];
    const gOff = ord.indexOf('G') * 12;
    const mOff = ord.indexOf('M') * 12;
    sv.setUint16(gOff + 0x00, speciesId, true);
    sv.setUint32(gOff + 0x04, 100, true);
    sub[mOff + 0x01] = metLocation;
    let sum = 0;
    for (let i = 0; i < 48; i += 2) sum = (sum + sv.getUint16(i, true)) & 0xffff;
    mv.setUint16(0x1c, sum, true);
    const key = (pid ^ otId) >>> 0;
    for (let i = 0; i < 48; i += 4) mv.setUint32(0x20 + i, (sv.getUint32(i, true) ^ key) >>> 0, true);
    mon[0x54] = 5;
    mv.setUint16(0x56, hp, true);
    mv.setUint16(0x58, maxHp, true);
    return mon;
  };

  const ewram = new Uint8Array(256 * 1024);
  const iwram = new Uint8Array(32 * 1024);
  const offsets = GEN3_OFFSETS.firered_slnet;
  const off = (addr) => addr & 0x3ffff;

  const memBridge = {
    isReady: () => true,
    readBytes(addr, len) {
      if ((addr >>> 24) === 0x02) return ewram.subarray(addr & 0x3ffff, (addr & 0x3ffff) + len);
      if ((addr >>> 24) === 0x03) return iwram.subarray(addr & 0x7fff, (addr & 0x7fff) + len);
      return null;
    },
    writeBytes(addr, arr) {
      if ((addr >>> 24) === 0x02) ewram.set(arr, addr & 0x3ffff);
      else if ((addr >>> 24) === 0x03) iwram.set(arr, addr & 0x7fff);
    }
  };

  const mon = new Gen3MemoryMonitor(memBridge, 'firered_slnet');
  const dvEwram = new DataView(ewram.buffer);

  // Equipe com 2 Pokémon: Squirtle (rota 88, vivo) e Pidgey (rota 102, HP 0)
  ewram[off(offsets.partyCount)] = 2;
  ewram.set(buildPartyMon({ pid: 1001, speciesId: 7, metLocation: 88, hp: 20, maxHp: 20 }), off(offsets.partyBase));
  ewram.set(buildPartyMon({ pid: 1002, speciesId: 16, metLocation: 102, hp: 0, maxHp: 18 }), off(offsets.partyBase + 100));

  // Em combate ativo: releasePokemon deve recusar alterar a party para evitar softlock
  dvEwram.setUint32(off(offsets.battleTypeFlags), 0x0001, true);
  ewram[off(offsets.battleOutcome)] = 0;
  const inBattleRes = mon.releasePokemon(102, 1002);
  assert.equal(inBattleRes.released, false);
  assert.equal(inBattleRes.reason, 'IN_BATTLE');
  assert.equal(ewram[off(offsets.partyCount)], 2, 'Party não deve ser alterada no meio da batalha');

  // Mesmo fora de battleOutcome, se slNetCoopBattleActive estiver ativo, deve recusar
  ewram[off(offsets.battleOutcome)] = 1;
  mon.setSlNetCoopBattleActive(true);
  assert.equal(mon.releasePokemon(102, 1002).reason, 'IN_BATTLE');

  // Ao fim do combate, libera o Pokémon nocauteado sem travamento
  mon.setSlNetCoopBattleActive(false);
  const afterBattleRes = mon.releasePokemon(102, 1002);
  assert.equal(afterBattleRes.released, true);
  assert.equal(afterBattleRes.location, 'PARTY');
  assert.equal(ewram[off(offsets.partyCount)], 1);

  // Se houver um slot temporário de parceiro injetado, não deve deixar apagar o único mon próprio
  ewram[off(offsets.partyCount)] = 2;
  ewram.set(buildPartyMon({ pid: 9999, otId: 777, speciesId: 1, metLocation: 88, hp: 19, maxHp: 19 }), off(offsets.partyBase + 100));
  mon.setInjectedPartnerPids([9999]);
  const lastOwnRes = mon.releasePokemon(88, 1001);
  assert.equal(lastOwnRes.released, false);
  assert.equal(lastOwnRes.reason, 'LAST_PARTY_MON');
});

test('Radar gráfico da aba Radar permanece visível em áreas sem itens, modo manual, convidado Co-op e prévia inicial', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const appJs = fs.readFileSync(path.resolve('public/js/app.js'), 'utf8');

  assert.equal(
    appJs.includes('if (pose && !this.itemsManualSection && sameMapItems.length > 0)'),
    false,
    'Radar gráfico não pode sumir quando subárea está vazia, modo manual ou pose pendente'
  );
  assert.ok(appJs.includes('hostLivePoseForItems'), 'Convidado Story Co-op deve herdar pose do host no radar');
  assert.ok(appJs.includes('data-radar-kind="partner"'), 'Radar deve exibir marcador do parceiro quando no mesmo mapa');
  assert.ok(appJs.includes('data-radar-uid'), 'Marcadores do radar devem ser clicáveis para destaque');
});
