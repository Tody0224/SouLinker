import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  SLNET_OFF,
  SLNET_PKT,
  SLNET_RING_MASK,
  SLNET_VERSION,
  SouLinkerNetBridge,
  decodeBase64Bytes,
  encodeBase64Bytes
} from '../public/js/emulator/soulinker-net-bridge.js';
import { GEN3_OFFSETS, Gen3MemoryMonitor } from '../public/js/emulator/gen3-memory.js';
import {
  buildSlNetBattleJoinPacket,
  detectDoubleBattleControllerTurn,
  extractSlNetPartnerUpdates
} from '../public/js/emulator/gen3-coop-battle.js';
import { MgbaBridge, isFireRedSlNetRom } from '../public/js/emulator/mgba-bridge.js';
import { encodeGbaString } from '../public/js/data/routes-gen3.js';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');
const serverApi = require('../server');

const ORDERS = [
  'GAEM', 'GAME', 'GEAM', 'GEMA', 'GMAE', 'GMEA',
  'AGEM', 'AGME', 'AEGM', 'AEMG', 'AMGE', 'AMEG',
  'EGAM', 'EGMA', 'EAGM', 'EAMG', 'EMGA', 'EMAG',
  'MGAE', 'MGEA', 'MAGE', 'MAEG', 'MEGA', 'MEAG'
];

const BATTLE_TYPE_DOUBLE = 1 << 0;
const BATTLE_TYPE_TRAINER = 1 << 3;
const BATTLE_TYPE_FIRST_BATTLE = 1 << 10;
const TRAINER_RIVAL_OAKS_LAB_SQUIRTLE = 326;

function buildGen3Mon({
  species,
  level = 5,
  nickname = 'MON',
  pid = 0x12345678,
  otId = 0x00001234,
  hp = 20,
  maxHp = 20,
  metLoc = 88
}) {
  const mon = new Uint8Array(100);
  const mv = new DataView(mon.buffer);
  mv.setUint32(0x00, pid >>> 0, true);
  mv.setUint32(0x04, otId >>> 0, true);
  mon.set(encodeGbaString(nickname, 10), 0x08);
  mon[0x12] = 2; // EN
  mon[0x13] = 0x02; // hasSpecies

  const sub = new Uint8Array(48);
  const sv = new DataView(sub.buffer);
  const ord = ORDERS[(pid >>> 0) % 24];
  const gOff = ord.indexOf('G') * 12;
  const aOff = ord.indexOf('A') * 12;
  const mOff = ord.indexOf('M') * 12;

  sv.setUint16(gOff + 0x00, species, true);
  sv.setUint16(gOff + 0x02, 0, true);
  sv.setUint32(gOff + 0x04, 135, true);
  sub[gOff + 0x09] = 70;

  sv.setUint16(aOff + 0x00, 33, true); // Tackle
  sub[aOff + 0x08] = 35;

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
  mv.setUint16(0x58, maxHp, true);
  mv.setUint16(0x5a, 11, true);
  mv.setUint16(0x5c, 11, true);
  mv.setUint16(0x5e, 11, true);
  mv.setUint16(0x60, 11, true);
  mv.setUint16(0x62, 11, true);
  return mon;
}

function createFireRedSlNetHeapPlayer({ otId = 0x1111, gender = 0 } = {}) {
  const heap = new Uint8Array(4 * 1024 * 1024);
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

  // struct GBAMemory { bios, wram, iwram, rom }
  hv.setUint32(0x2000, biosBase, true);
  hv.setUint32(0x2004, ewramBase, true);
  hv.setUint32(0x2008, iwramBase, true);
  hv.setUint32(0x200c, romBase, true);

  // SaveBlock1 @ 0x02010000, SaveBlock2 @ 0x02014000, Storage @ 0x02018000
  const sb1Off = 0x10000;
  const sb2Off = 0x14000;
  const storageOff = 0x18000;
  hv.setUint32(iwramBase + (GEN3_OFFSETS.firered_slnet.saveBlock1Ptr & 0x7fff), 0x02000000 + sb1Off, true);
  hv.setUint32(iwramBase + (GEN3_OFFSETS.firered_slnet.saveBlock2Ptr & 0x7fff), 0x02000000 + sb2Off, true);
  hv.setUint32(iwramBase + (GEN3_OFFSETS.firered_slnet.pokemonStoragePtr & 0x7fff), 0x02000000 + storageOff, true);

  // SaveBlock2: playerGender (+0x08), trainerId (+0x0A), textSpeed FAST (+0x14), SET mode (+0x15)
  heap[ewramBase + sb2Off + 0x08] = gender;
  hv.setUint32(ewramBase + sb2Off + 0x0a, otId >>> 0, true);
  heap[ewramBase + sb2Off + 0x14] = 0x02;
  heap[ewramBase + sb2Off + 0x15] = 0x02;

  // SLNET001 mailbox @ EWRAM + 0x03C484
  const mbOff = 0x3c484;
  heap.set(Buffer.from('SLNET001', 'ascii'), ewramBase + mbOff);
  hv.setUint16(ewramBase + mbOff + SLNET_OFF.VERSION, SLNET_VERSION, true);
  hv.setUint16(ewramBase + mbOff + SLNET_OFF.ROM_CAPS, 0x07, true);

  const bridge = new MgbaBridge(null, { preferredGameVersion: 'firered' });
  bridge.mode = 'WASM';
  bridge.romLoaded = true;
  bridge._lastRomBytes = romBytes;
  bridge.module = { HEAPU8: heap };
  bridge.scanHeapRegions();

  const ewramView = new DataView(heap.buffer, ewramBase, 0x40000);
  return {
    heap,
    hv,
    ewramBase,
    iwramBase,
    sb1Off,
    sb2Off,
    mbOff,
    bridge,
    setCoords(mapGroup, mapNum, x, y, facing = 1, state = 0, trainerId = 0, seq = 1) {
      // SaveBlock1 coords (+0x00 x, +0x02 y, +0x04 mapGroup, +0x05 mapNum)
      ewramView.setInt16(sb1Off + 0x00, x, true);
      ewramView.setInt16(sb1Off + 0x02, y, true);
      heap[ewramBase + sb1Off + 0x04] = mapGroup;
      heap[ewramBase + sb1Off + 0x05] = mapNum;

      // SLNET localPose
      const lp = mbOff + SLNET_OFF.LOCAL_POSE;
      heap[ewramBase + lp + 0] = mapGroup;
      heap[ewramBase + lp + 1] = mapNum;
      ewramView.setInt16(lp + 2, x, true);
      ewramView.setInt16(lp + 4, y, true);
      heap[ewramBase + lp + 6] = facing;
      heap[ewramBase + lp + 7] = 0; // WALK
      heap[ewramBase + lp + 8] = gender;
      heap[ewramBase + lp + 9] = state;
      ewramView.setUint16(lp + 10, trainerId, true);
      ewramView.setUint16(lp + 12, seq, true);
    },
    setParty(mons) {
      const countOff = GEN3_OFFSETS.firered_slnet.partyCount & 0x3ffff;
      const baseOff = GEN3_OFFSETS.firered_slnet.partyBase & 0x3ffff;
      heap.fill(0, ewramBase + baseOff, ewramBase + baseOff + 600);
      heap[ewramBase + countOff] = mons.length;
      mons.forEach((m, i) => {
        heap.set(m, ewramBase + baseOff + i * 100);
      });
    },
    setBattleState({ active, battleFlags = 0, outcome = 0, inBattleByte = 0 }) {
      const flagsOff = GEN3_OFFSETS.firered_slnet.battleTypeFlags & 0x3ffff;
      const outOff = GEN3_OFFSETS.firered_slnet.battleOutcome & 0x3ffff;
      const mainOff = GEN3_OFFSETS.firered_slnet.mainInBattle & 0x7fff;
      ewramView.setUint32(flagsOff, battleFlags >>> 0, true);
      heap[ewramBase + outOff] = outcome;
      heap[iwramBase + mainOff] = active ? (inBattleByte | 0x02) : 0;
    },
    enqueueTxPacket(type, payloadBytes) {
      const head = ewramView.getUint16(mbOff + SLNET_OFF.TX_HEAD, true) & SLNET_RING_MASK;
      const total = 4 + payloadBytes.length;
      const framed = new Uint8Array(total);
      framed[0] = type;
      framed[1] = 0;
      framed[2] = payloadBytes.length & 0xff;
      framed[3] = (payloadBytes.length >> 8) & 0xff;
      framed.set(payloadBytes, 4);
      for (let i = 0; i < total; i += 1) {
        heap[ewramBase + mbOff + SLNET_OFF.TX_BUF + ((head + i) & SLNET_RING_MASK)] = framed[i];
      }
      ewramView.setUint16(mbOff + SLNET_OFF.TX_HEAD, (head + total) & SLNET_RING_MASK, true);
      return framed;
    },
    popRxPacket() {
      const head = ewramView.getUint16(mbOff + SLNET_OFF.RX_HEAD, true) & SLNET_RING_MASK;
      const tail = ewramView.getUint16(mbOff + SLNET_OFF.RX_TAIL, true) & SLNET_RING_MASK;
      const avail = (head - tail) & SLNET_RING_MASK;
      if (avail < 4) return null;
      const len =
        heap[ewramBase + mbOff + SLNET_OFF.RX_BUF + ((tail + 2) & SLNET_RING_MASK)] |
        (heap[ewramBase + mbOff + SLNET_OFF.RX_BUF + ((tail + 3) & SLNET_RING_MASK)] << 8);
      const total = 4 + len;
      if (avail < total) return null;
      const out = new Uint8Array(total);
      for (let i = 0; i < total; i += 1) {
        out[i] = heap[ewramBase + mbOff + SLNET_OFF.RX_BUF + ((tail + i) & SLNET_RING_MASK)];
      }
      ewramView.setUint16(mbOff + SLNET_OFF.RX_TAIL, (tail + total) & SLNET_RING_MASK, true);
      return {
        type: out[0],
        payload: out.subarray(4),
        raw: out
      };
    },
    readPartnerPose() {
      const pp = ewramBase + mbOff + SLNET_OFF.PARTNER_POSE;
      const dv = new DataView(heap.buffer, pp, 16);
      return {
        mapGroup: heap[pp + 0],
        mapNum: heap[pp + 1],
        x: dv.getInt16(2, true),
        y: dv.getInt16(4, true),
        facing: heap[pp + 6],
        state: heap[pp + 9],
        trainerId: dv.getUint16(10, true),
        seq: dv.getUint16(12, true)
      };
    }
  };
}

function connectWs(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const queue = [];
    const waiters = [];
    ws.received = [];

    ws.on('message', (raw) => {
      const parsed = JSON.parse(String(raw));
      ws.received.push(parsed);
      if (waiters.length > 0) {
        waiters.shift().resolve(parsed);
      } else {
        queue.push(parsed);
      }
    });

    ws.nextMessage = (predicate = () => true, timeoutMs = 4000) =>
      new Promise((res, rej) => {
        while (queue.length > 0) {
          const msg = queue.shift();
          if (predicate(msg)) return res(msg);
        }
        const timer = setTimeout(() => rej(new Error('Timed out waiting for WS message')), timeoutMs);
        const waitNext = () => {
          waiters.push({
            resolve: (msg) => {
              if (predicate(msg)) {
                clearTimeout(timer);
                res(msg);
              } else {
                waitNext();
              }
            }
          });
        };
        waitNext();
      });

    ws.sendJson = (obj) => ws.send(JSON.stringify(obj));
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

let wsUrl = '';
let ownServer = false;

test.before(async () => {
  if (!serverApi.server.listening) {
    ownServer = true;
    await new Promise((resolve) => {
      serverApi.server.listen(0, '127.0.0.1', () => {
        const { port } = serverApi.server.address();
        wsUrl = `ws://127.0.0.1:${port}`;
        resolve();
      });
    });
  } else {
    const { port } = serverApi.server.address();
    wsUrl = `ws://127.0.0.1:${port}`;
  }
});

test.after(async () => {
  if (ownServer && serverApi.server.listening) {
    await new Promise((resolve) => serverApi.server.close(resolve));
  }
});

test('E2E 2-user FireRed Online Co-op simulation: Lobby -> Pallet/Oaks Lab -> Starters -> Oak Lab Rival 2v2 Doubles + Turn Actions', async () => {
  // 0) Verify C source + hooks enforce Doubles (2v2) on Oak's Lab Rival (including BATTLE_TYPE_FIRST_BATTLE override & Pidgey partner)
  const battleC = fs.readFileSync(path.resolve('tools/pokefirered-coop/src/soulinker_battle.c'), 'utf8');
  const hooksPatch = fs.readFileSync(path.resolve('tools/pokefirered-coop/pokefirered-hooks.patch'), 'utf8');
  assert.ok(battleC.includes('gBattleTypeFlags = BATTLE_TYPE_TRAINER | BATTLE_TYPE_DOUBLE;'));
  assert.ok(battleC.includes('TRAINER_RIVAL_OAKS_LAB_SQUIRTLE'));
  assert.ok(battleC.includes('SPECIES_PIDGEY'));
  assert.ok(hooksPatch.includes('if (SouLinker_IsCoopBattleActive() && gTrainers[trainerNum].partySize == 1)\n+        return 2;'));

  // 1) Connect two real players over WebSocket into a FireRed coop2_story room
  const ws1 = await connectWs(wsUrl);
  const ws2 = await connectWs(wsUrl);
  const roomName = `sim-firered-rival-${Date.now()}`;

  try {
    ws1.sendJson({
      type: 'JOIN_ROOM',
      playerId: 'sim-p1',
      playerName: 'RedHost',
      roomId: roomName,
      console: 'gba',
      format: 'coop2_story',
      gameVersion: 'firered',
      rules: { forceSetMode: true, noItemsInBattle: true, firstEncounterOnly: true }
    });
    const p1Created = await ws1.nextMessage((m) => m.type === 'ROOM_STATE');
    const roomCode = p1Created.room.roomCode;
    assert.equal(p1Created.room.format, 'coop2_story');
    assert.equal(p1Created.room.gameVersion, 'firered');

    ws2.sendJson({
      type: 'JOIN_ROOM',
      mode: 'join',
      playerId: 'sim-p2',
      playerName: 'LeafGuest',
      roomId: roomCode
    });
    const p2Joined = await ws2.nextMessage((m) => m.type === 'ROOM_STATE' && m.room.players.length === 2);
    await ws1.nextMessage((m) => m.type === 'ROOM_STATE' && m.room.players.length === 2);
    assert.equal(p2Joined.room.players.filter((p) => p.connected).length, 2);

    // 2) Initialize both GBA FireRed SLNET heaps, SouLinkerNetBridges, and Gen3MemoryMonitors
    const p1Core = createFireRedSlNetHeapPlayer({ otId: 0x1111, gender: 0 });
    const p2Core = createFireRedSlNetHeapPlayer({ otId: 0x2222, gender: 1 });

    assert.equal(p1Core.bridge.detectedLayout.version, 'firered_slnet');
    assert.equal(p2Core.bridge.detectedLayout.version, 'firered_slnet');

    const p1Net = new SouLinkerNetBridge({
      bridge: p1Core.bridge,
      onSendPose: (pose) => ws1.sendJson({ type: 'SLNET_POSE', pose: encodeBase64Bytes(pose) }),
      onSendPacket: (pkt) => ws1.sendJson({ type: 'SLNET_PKT', pkt: encodeBase64Bytes(pkt) })
    });
    const p2Net = new SouLinkerNetBridge({
      bridge: p2Core.bridge,
      onSendPose: (pose) => ws2.sendJson({ type: 'SLNET_POSE', pose: encodeBase64Bytes(pose) }),
      onSendPacket: (pkt) => ws2.sendJson({ type: 'SLNET_PKT', pkt: encodeBase64Bytes(pkt) })
    });

    ws1.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === 'SLNET_POSE' && m.pose) p1Net.receivePartnerPose(decodeBase64Bytes(m.pose));
      if (m.type === 'SLNET_PKT' && m.pkt) p1Net.receivePartnerPacket(decodeBase64Bytes(m.pkt));
    });
    ws2.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === 'SLNET_POSE' && m.pose) p2Net.receivePartnerPose(decodeBase64Bytes(m.pose));
      if (m.type === 'SLNET_PKT' && m.pkt) p2Net.receivePartnerPacket(decodeBase64Bytes(m.pkt));
    });

    p1Net.setLinkState({ connected: true, localSlot: 0, partnerOnline: true });
    p2Net.setLinkState({ connected: true, localSlot: 1, partnerOnline: true });
    assert.equal(p1Net.discoverMailbox(), true);
    assert.equal(p2Net.discoverMailbox(), true);

    const p1Mon = new Gen3MemoryMonitor(p1Core.bridge, 'firered_slnet');
    const p2Mon = new Gen3MemoryMonitor(p2Core.bridge, 'firered_slnet');
    const p1Events = { captures: [], faints: [], violations: [] };
    const p2Events = { captures: [], faints: [], violations: [] };
    const tickMonitor = (mon, net, events, ws) => {
      const slNetInBattle = net.isInCoopBattle();
      mon.setSlNetCoopBattleActive(slNetInBattle);
      const state = mon.tick({ forceSetMode: true, noItemsInBattle: true }, {
        onNewCapture: (m) => {
          events.captures.push(m);
          ws.sendJson({
            type: 'ROUTE_ENCOUNTER',
            routeId: m.routeId,
            routeName: 'Pallet Town',
            status: 'CAPTURED',
            pokemon: m
          });
        },
        onPokemonFainted: (m) => events.faints.push(m),
        onViolation: (v) => events.violations.push(v)
      });
      const ownParty = state.party.filter((m) => !(slNetInBattle && !mon.knownPids.has(m.pid)));
      return { state, ownParty };
    };

    // 3) Both players walk inside Oak's Lab (mapGroup=4, mapNum=3) and sync PokeMMO poses over live WebSocket
    p1Core.setCoords(4, 3, 6, 4, 2, 0, 0, 1);
    p2Core.setCoords(4, 3, 7, 4, 2, 0, 0, 1);
    p1Net.tick(1000);
    p2Net.tick(1000);

    await ws2.nextMessage((m) => m.type === 'SLNET_POSE');
    await ws1.nextMessage((m) => m.type === 'SLNET_POSE');
    const p2SawP1 = p2Core.readPartnerPose();
    const p1SawP2 = p1Core.readPartnerPose();
    assert.deepEqual({ g: p2SawP1.mapGroup, n: p2SawP1.mapNum, x: p2SawP1.x, y: p2SawP1.y }, { g: 4, n: 3, x: 6, y: 4 });
    assert.deepEqual({ g: p1SawP2.mapGroup, n: p1SawP2.mapNum, x: p1SawP2.x, y: p1SawP2.y }, { g: 4, n: 3, x: 7, y: 4 });

    // 4) P1 chooses Bulbasaur Lv.5, P2 chooses Charmander Lv.5 in Oak's Lab (metLocation = 88)
    const bulba = buildGen3Mon({ species: 1, level: 5, nickname: 'BULBA', pid: 0x10203041, otId: 0x1111, hp: 20, maxHp: 20, metLoc: 88 });
    const charm = buildGen3Mon({ species: 4, level: 5, nickname: 'CHARM', pid: 0x20304051, otId: 0x2222, hp: 19, maxHp: 19, metLoc: 88 });
    p1Core.setParty([bulba]);
    p2Core.setParty([charm]);

    const t1 = tickMonitor(p1Mon, p1Net, p1Events, ws1);
    const t2 = tickMonitor(p2Mon, p2Net, p2Events, ws2);
    assert.equal(p1Events.captures.length, 1);
    assert.equal(p1Events.captures[0].speciesName, 'Bulbasaur');
    assert.equal(p2Events.captures.length, 1);
    assert.equal(p2Events.captures[0].speciesName, 'Charmander');
    assert.equal(t1.ownParty.length, 1);
    assert.equal(t2.ownParty.length, 1);

    // 5) P1 triggers Oak's Lab Rival (trainerId=326) -> sends SLNET_PKT_BATTLE_WAIT_OPEN (0x10) over WebSocket
    const waitPayload = new Uint8Array(332);
    const wdv = new DataView(waitPayload.buffer);
    waitPayload[0] = 0; // TRAINER
    waitPayload[1] = 4; // mapGroup Oak's Lab
    waitPayload[2] = 3; // mapNum
    waitPayload[3] = 0;
    wdv.setUint16(4, TRAINER_RIVAL_OAKS_LAB_SQUIRTLE, true);
    waitPayload[12] = 1; // partyCount
    wdv.setUint32(16, 0xabcd1234, true); // rngSeed
    wdv.setUint32(20, 0x1111, true);
    waitPayload.set(bulba, 32);

    p1Core.enqueueTxPacket(SLNET_PKT.BATTLE_WAIT_OPEN, waitPayload);
    p1Net.tick(1100);

    await ws2.nextMessage((m) => m.type === 'SLNET_PKT');
    const p2WaitRx = p2Core.popRxPacket();
    assert.ok(p2WaitRx);
    assert.equal(p2WaitRx.type, SLNET_PKT.BATTLE_WAIT_OPEN);
    assert.equal(new DataView(p2WaitRx.payload.buffer, p2WaitRx.payload.byteOffset).getUint16(4, true), TRAINER_RIVAL_OAKS_LAB_SQUIRTLE);

    // 6) P2 presses A -> sends SLNET_PKT_BATTLE_JOIN (0x11) with Charmander -> P1 receives over WebSocket
    const joinPayload = new Uint8Array(320);
    const jdv = new DataView(joinPayload.buffer);
    joinPayload[0] = 1; // accepted
    joinPayload[1] = 1; // female
    joinPayload[2] = 1; // partyCount
    jdv.setUint16(4, TRAINER_RIVAL_OAKS_LAB_SQUIRTLE, true);
    jdv.setUint32(8, 0x2222, true);
    joinPayload.set(charm, 20);

    p2Core.enqueueTxPacket(SLNET_PKT.BATTLE_JOIN, joinPayload);
    p2Net.tick(1200);

    await ws1.nextMessage((m) => m.type === 'SLNET_PKT');
    const p1JoinRx = p1Core.popRxPacket();
    assert.ok(p1JoinRx);
    assert.equal(p1JoinRx.type, SLNET_PKT.BATTLE_JOIN);

    // 7) Both enter Oak's Lab Rival 2v2 Doubles battle (BATTLE_TYPE_TRAINER | BATTLE_TYPE_DOUBLE, merged party [Bulba, Charm])
    p1Core.setCoords(4, 3, 5, 7, 1, 2 /* SLNET_STATE_IN_BATTLE */, TRAINER_RIVAL_OAKS_LAB_SQUIRTLE, 2);
    p2Core.setCoords(4, 3, 7, 4, 2, 2 /* SLNET_STATE_IN_BATTLE */, TRAINER_RIVAL_OAKS_LAB_SQUIRTLE, 2);
    p1Core.setParty([bulba, charm]);
    p2Core.setParty([bulba, charm]);
    p1Core.setBattleState({ active: true, battleFlags: BATTLE_TYPE_TRAINER | BATTLE_TYPE_DOUBLE });
    p2Core.setBattleState({ active: true, battleFlags: BATTLE_TYPE_TRAINER | BATTLE_TYPE_DOUBLE });

    p1Net.tick(1300);
    p2Net.tick(1300);
    assert.equal(p1Net.isInCoopBattle(), true);
    assert.equal(p2Net.isInCoopBattle(), true);

    // Simulate Rival hitting P2's Charmander down to 0 HP (and P2 healing? No violations, no false capture/faint on P1!)
    const faintedCharm = buildGen3Mon({ species: 4, level: 5, nickname: 'CHARM', pid: 0x20304051, otId: 0x2222, hp: 0, maxHp: 19, metLoc: 88 });
    p1Core.setParty([bulba, faintedCharm]);
    p2Core.setParty([bulba, faintedCharm]);

    const mid1 = tickMonitor(p1Mon, p1Net, p1Events, ws1);
    const mid2 = tickMonitor(p2Mon, p2Net, p2Events, ws2);
    assert.equal(mid1.state.isDoubleBattle, true);
    assert.equal(mid2.state.isDoubleBattle, true);
    assert.equal(p1Events.captures.length, 1, 'P1 must NOT falsely capture P2 Charmander during 2v2 merge');
    assert.equal(p2Events.captures.length, 1, 'P2 must NOT falsely capture P1 Bulbasaur during 2v2 merge');
    assert.equal(p1Events.faints.length, 0, 'P1 must NOT receive P2 faint event');
    assert.equal(p2Events.faints.length, 1, 'P2 accurately records own Charmander faint');
    assert.equal(mid1.ownParty.length, 1, 'P1 RAM_SYNC party stays isolated to P1 Bulbasaur');
    assert.equal(mid1.ownParty[0].speciesName, 'Bulbasaur');
    assert.equal(mid2.ownParty.length, 1, 'P2 RAM_SYNC party stays isolated to P2 Charmander');
    assert.equal(mid2.ownParty[0].speciesName, 'Charmander');
    assert.equal(p1Events.violations.length, 0);
    assert.equal(p2Events.violations.length, 0);

    // 8) Bidirectional Turn Actions (SLNET_PKT_BATTLE_ACTION 0x20) + Victory (SLNET_PKT_BATTLE_END 0x22)
    const p1Action = new Uint8Array([1, 0, 0 /* battler 0 */, 0 /* action */, 0 /* B_ACTION_USE_MOVE */, 0, 0, 0]);
    const p1Move = new Uint8Array([2, 0, 0 /* battler 0 */, 1 /* move+target */, 0x00, 0x01 /* move 0 -> enemy 1 */, 0, 0]);
    p1Core.enqueueTxPacket(SLNET_PKT.BATTLE_ACTION, p1Action);
    p1Core.enqueueTxPacket(SLNET_PKT.BATTLE_ACTION, p1Move);
    p1Net.tick(1400);

    await ws2.nextMessage((m) => m.type === 'SLNET_PKT');
    await ws2.nextMessage((m) => m.type === 'SLNET_PKT');
    const rxAct1 = p2Core.popRxPacket();
    const rxMove1 = p2Core.popRxPacket();
    assert.equal(rxAct1.type, SLNET_PKT.BATTLE_ACTION);
    assert.equal(rxAct1.payload[2], 0); // battler 0
    assert.equal(rxMove1.type, SLNET_PKT.BATTLE_ACTION);
    assert.equal(rxMove1.payload[3], 1); // kind = move+target

    const p2Action = new Uint8Array([1, 0, 2 /* battler 2 */, 0 /* action */, 0 /* B_ACTION_USE_MOVE */, 0, 0, 0]);
    p2Core.enqueueTxPacket(SLNET_PKT.BATTLE_ACTION, p2Action);
    p2Net.tick(1500);
    await ws1.nextMessage((m) => m.type === 'SLNET_PKT');
    const rxAct2 = p1Core.popRxPacket();
    assert.equal(rxAct2.type, SLNET_PKT.BATTLE_ACTION);
    assert.equal(rxAct2.payload[2], 2); // battler 2

    const endPkt = new Uint8Array([1 /* WON */, 0 /* TRAINER */, 0x46, 0x01 /* 326 */, 0x46, 0x06]);
    p1Core.enqueueTxPacket(SLNET_PKT.BATTLE_END, endPkt);
    p1Net.tick(1600);
    await ws2.nextMessage((m) => m.type === 'SLNET_PKT');
    const rxEnd = p2Core.popRxPacket();
    assert.equal(rxEnd.type, SLNET_PKT.BATTLE_END);
    assert.equal(rxEnd.payload[0], 1);

    // 9) Back to overworld with individual parties restored
    p1Core.setCoords(4, 3, 5, 7, 1, 0 /* OVERWORLD */, 0, 3);
    p2Core.setCoords(4, 3, 7, 4, 2, 0 /* OVERWORLD */, 0, 3);
    p1Core.setParty([bulba]);
    p2Core.setParty([faintedCharm]);
    p1Core.setBattleState({ active: false, battleFlags: BATTLE_TYPE_TRAINER | BATTLE_TYPE_DOUBLE, outcome: 1 });
    p2Core.setBattleState({ active: false, battleFlags: BATTLE_TYPE_TRAINER | BATTLE_TYPE_DOUBLE, outcome: 1 });
    p1Net.tick(1700);
    p2Net.tick(1700);
    assert.equal(p1Net.isInCoopBattle(), false);
    assert.equal(p2Net.isInCoopBattle(), false);
  } finally {
    ws1.close();
    ws2.close();
  }
});

test('Single-Truth FireRed SLNET 2v2 E2E: Guest initiates Rival fight -> local BATTLE_JOIN + PARTNER_ONLINE=0 + Host=Left/Guest=Right + post-battle EXP/flags sync', async (t) => {
  await serverApi.readyPromise;
  const addr = serverApi.server.address();
  const baseWs = `ws://127.0.0.1:${addr.port}`;

  const p1Core = createFireRedSlNetHeapPlayer({ otId: 0x1111, gender: 0 });
  const p2Core = createFireRedSlNetHeapPlayer({ otId: 0x2222, gender: 1 });
  const p1Mon = new Gen3MemoryMonitor(p1Core.bridge, 'firered_slnet');
  const p2Mon = new Gen3MemoryMonitor(p2Core.bridge, 'firered_slnet');

  const ws1 = await connectWs(baseWs);
  const ws2 = await connectWs(baseWs);

  try {
    ws1.send(JSON.stringify({
      type: 'JOIN_ROOM',
      mode: 'create',
      playerId: 'host-sus',
      playerName: 'sus',
      console: 'gba',
      format: 'coop2_story',
      gameVersion: 'firered',
      rules: { forceSetMode: true }
    }));
    const r1 = await ws1.nextMessage((m) => m.type === 'ROOM_STATE');
    const roomId = r1.room.id;

    ws2.send(JSON.stringify({
      type: 'JOIN_ROOM',
      mode: 'join',
      roomId,
      playerId: 'guest-pilk',
      playerName: 'pilk',
      console: 'gba',
      format: 'coop2_story',
      gameVersion: 'firered',
      rules: { forceSetMode: true }
    }));
    await ws2.nextMessage((m) => m.type === 'ROOM_STATE');

    // Give Host Squirtle (Lv.5) & Guest Bulbasaur (Lv.5)
    const squirtle = buildGen3Mon({ species: 7, level: 5, nickname: 'Gabriel', pid: 0x30405060, otId: 0x1111, hp: 20, maxHp: 20 });
    const bulbasaur = buildGen3Mon({ species: 1, level: 5, nickname: 'Gabriel', pid: 0x40506070, otId: 0x2222, hp: 19, maxHp: 19 });
    p1Core.setCoords(4, 3, 5, 7, 1, 0, 0, 1);
    p2Core.setCoords(4, 3, 6, 7, 1, 0, 0, 1);
    p1Core.setParty([squirtle]);
    p2Core.setParty([bulbasaur]);

    // Host syncs raw party to server -> Guest receives PARTNER_PARTY_SYNC
    const p1Raw = p1Mon.readRawParty();
    ws1.send(JSON.stringify({
      type: 'COOP_PARTY_SYNC',
      slots: p1Raw.slots.map((s) => ({
        originalIndex: s.originalIndex,
        pid: s.pid,
        otId: s.otId,
        speciesId: s.speciesId,
        speciesName: s.speciesName,
        nickname: s.nickname,
        level: s.level,
        hp: s.hp,
        maxHp: s.maxHp,
        rawBase64: s.rawBase64
      }))
    }));
    const partyMsg = await ws2.nextMessage((m) => m.type === 'PARTNER_PARTY_SYNC');
    assert.equal(partyMsg.slots.length, 1);
    assert.equal(partyMsg.slots[0].speciesName, 'Squirtle');

    // Setup SLNET bridge on Guest with Single-Truth interception
    const guestForwardedNet = [];
    const p2Net = new SouLinkerNetBridge({
      bridge: p2Core.bridge,
      onSendPacket: (framed) => {
        if (framed[0] === SLNET_PKT.BATTLE_WAIT_OPEN) {
          const built = buildSlNetBattleJoinPacket({
            partySlots: partyMsg.slots,
            localOtId: 0x2222,
            partnerName: 'sus',
            trainerId: TRAINER_RIVAL_OAKS_LAB_SQUIRTLE
          });
          assert.ok(built);
          assert.equal(built.framedBytes.length, 324);
          p2Net.injectLocalRxPacket(built.framedBytes);
          return;
        }
        guestForwardedNet.push(framed);
      }
    });
    p2Net.setLinkState({ connected: true, localSlot: 1, partnerOnline: true });

    // Guest talks to Rival -> ROM pushes BATTLE_WAIT_OPEN
    const waitPayload = new Uint8Array(332);
    new DataView(waitPayload.buffer).setUint16(4, TRAINER_RIVAL_OAKS_LAB_SQUIRTLE, true);
    p2Core.enqueueTxPacket(SLNET_PKT.BATTLE_WAIT_OPEN, waitPayload);
    p2Net.tick(2000);

    // Must NOT forward BATTLE_WAIT_OPEN over WS, and MUST inject BATTLE_JOIN locally into Guest RX ring!
    assert.equal(guestForwardedNet.length, 0);
    const localJoinRx = p2Core.popRxPacket();
    assert.ok(localJoinRx);
    assert.equal(localJoinRx.type, SLNET_PKT.BATTLE_JOIN);
    assert.equal(localJoinRx.payload.length, 320);

    // Guest's ROM launches the SINGLE 2v2 battle ([Host Squirtle, Guest Bulbasaur]) and enters IN_BATTLE (state=2)
    p2Core.setCoords(4, 3, 6, 7, 1, 2, TRAINER_RIVAL_OAKS_LAB_SQUIRTLE, 2);
    p2Core.setBattleState({ active: true, battleFlags: BATTLE_TYPE_TRAINER | BATTLE_TYPE_DOUBLE });
    p2Net.tick(2050);
    assert.equal(p2Net.isInCoopBattle(), true);

    // Single-Truth marks PARTNER_ONLINE = 0 inside mailbox so ROM drops remote wait & runs without move-select freeze
    p2Net.setSingleTruthBattle(true);
    const mbOnline = p2Core.heap[p2Core.ewramBase + p2Core.mbOff + SLNET_OFF.PARTNER_ONLINE];
    assert.equal(mbOnline, 0);

    // Guest announces COOP_BATTLE_START with Host = Left (slot 0), Guest = Right (slot 1)
    ws2.send(JSON.stringify({
      type: 'COOP_BATTLE_START',
      leftPlayerId: 'host-sus',
      rightPlayerId: 'guest-pilk',
      leaderMons: [{ speciesName: 'Bulbasaur', level: 5 }],
      partnerMons: [{ speciesName: 'Squirtle', level: 5 }]
    }));
    const startedOnHost = await ws1.nextMessage((m) => m.type === 'COOP_BATTLE_STARTED');
    assert.equal(startedOnHost.leaderId, 'guest-pilk');
    assert.equal(startedOnHost.leftPlayerId, 'host-sus');
    assert.equal(startedOnHost.rightPlayerId, 'guest-pilk');

    // Verify firered_slnet IWRAM gBattlerControllerFuncs detection works in O(1) at 0x03006E30 (and bulk scan fallback)
    const ctrlAddr = 0x03006e30;
    const ctrlIwramOff = ctrlAddr & 0x7fff;
    const P_IDLE = 0x08057001;
    const E_IDLE = 0x08059001;
    const P_CHOOSE = 0x08057225;
    p2Core.hv.setUint32(p2Core.iwramBase + ctrlIwramOff + 0, P_IDLE, true);
    p2Core.hv.setUint32(p2Core.iwramBase + ctrlIwramOff + 4, E_IDLE, true);
    p2Core.hv.setUint32(p2Core.iwramBase + ctrlIwramOff + 8, P_IDLE, true);
    p2Core.hv.setUint32(p2Core.iwramBase + ctrlIwramOff + 12, E_IDLE, true);
    const tracker = {};
    let turn = p2Mon.detectDoubleBattleTurn(tracker);
    assert.equal(turn.detected, true);
    assert.equal(turn.addr, ctrlAddr);
    assert.equal(turn.slot, -1);

    // Slot 0 turn (Left = Host Squirtle): Host can send COOP_BATTLE_INPUT -> Guest receives COOP_BATTLE_REMOTE_INPUT
    p2Core.hv.setUint32(p2Core.iwramBase + ctrlIwramOff + 0, P_CHOOSE, true);
    turn = p2Mon.detectDoubleBattleTurn(tracker);
    assert.equal(turn.slot, 0);
    ws2.send(JSON.stringify({ type: 'COOP_BATTLE_TURN', slot: 0 }));
    await ws1.nextMessage((m) => m.type === 'COOP_BATTLE_TURN_UPDATE' && m.slot === 0);

    ws1.send(JSON.stringify({ type: 'COOP_BATTLE_INPUT', button: 'A', state: 'down' }));
    const remoteInput = await ws2.nextMessage((m) => m.type === 'COOP_BATTLE_REMOTE_INPUT');
    assert.equal(remoteInput.button, 'A');
    assert.equal(remoteInput.fromPlayerId, 'host-sus');

    // Also test bulk readBlock relocation detection for firered_slnet if moved in IWRAM
    const relocatedAddr = 0x03007200;
    const relMap = new Uint8Array(0x8000);
    const rdv = new DataView(relMap.buffer);
    rdv.setUint32(0x7200 + 0, P_IDLE, true);
    rdv.setUint32(0x7200 + 4, E_IDLE, true);
    rdv.setUint32(0x7200 + 8, P_IDLE, true);
    rdv.setUint32(0x7200 + 12, E_IDLE, true);
    let u32Reads = 0;
    let blkReads = 0;
    const relTurn = detectDoubleBattleControllerTurn(
      (a) => { u32Reads++; return rdv.getUint32(a & 0x7fff, true); },
      'firered_slnet',
      {},
      (a, l) => { blkReads++; return relMap.subarray(0, l); }
    );
    assert.equal(relTurn.detected, true);
    assert.equal(relTurn.addr, relocatedAddr);
    assert.equal(blkReads, 1);
    assert.ok(u32Reads <= 40, 'Should NOT run 2048 individual readU32 calls when readBlock is provided');

    // Battle ends: snapshot Host's Squirtle (now damaged HP=14, Lv.6) BEFORE ROM restores party, extract & sync back
    const postSquirtleReenc = buildGen3Mon({ species: 7, level: 6, nickname: 'Gabriel', pid: 0x30405060, otId: 0x2222, hp: 14, maxHp: 22 });
    const latestSlots = new Map([[0x30405060, { rawBytes: postSquirtleReenc, pid: 0x30405060, otId: 0x2222, level: 6, hp: 14, maxHp: 22 }]]);
    const builtJoin = buildSlNetBattleJoinPacket({ partySlots: partyMsg.slots, localOtId: 0x2222, partnerName: 'sus', trainerId: TRAINER_RIVAL_OAKS_LAB_SQUIRTLE });
    const partnerUpdates = extractSlNetPartnerUpdates(latestSlots, builtJoin.entries);
    assert.equal(partnerUpdates.length, 1);
    assert.equal(partnerUpdates[0].originalOtId, 0x1111);
    assert.equal(partnerUpdates[0].level, 6);
    assert.equal(partnerUpdates[0].hp, 14);

    p2Net.setSingleTruthBattle(false);
    assert.equal(p2Core.heap[p2Core.ewramBase + p2Core.mbOff + SLNET_OFF.PARTNER_ONLINE], 1);

    ws2.send(JSON.stringify({ type: 'COOP_BATTLE_END', partnerUpdates }));
    const syncBack = await ws1.nextMessage((m) => m.type === 'COOP_BATTLE_SYNC_BACK');
    const applied = p1Mon.applyPartnerBattleUpdates(syncBack.partnerUpdates);
    assert.equal(applied, 1);
    const updatedHostParty = p1Mon.readParty();
    assert.equal(updatedHostParty[0].level, 6);
    assert.equal(updatedHostParty[0].hp, 14);

    // Post-battle Trainer Flags sync even though battleTypeFlags retains stale bits after battle!
    p1Core.setBattleState({ active: false, battleFlags: BATTLE_TYPE_TRAINER | BATTLE_TYPE_DOUBLE, outcome: 1 });
    const flagBytes = new Uint8Array(96);
    flagBytes[40] = 0x40;
    const wroteFlags = p1Mon.writeStoryProgressFlags(flagBytes, 0x01);
    assert.equal(wroteFlags, true);
    const readBackFlags = p1Mon.readStoryProgressFlags();
    assert.equal(readBackFlags.trainerFlags[40] & 0x40, 0x40);
    assert.equal(readBackFlags.badgeMask & 0x01, 0x01);
  } finally {
    ws1.close();
    ws2.close();
  }
});
