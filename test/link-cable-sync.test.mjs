import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LINK_BASE_FPS,
  DEFAULT_LINK_INPUT_DELAY_FRAMES,
  LINK_FRAME_SYNC_INTERVAL,
  MAX_LINK_LEAD_FRAMES,
  LINK_CATCHUP_RESUME_FRAMES,
  computeLinkPacingFps,
  detectLinkPositionMismatch,
  encodeButtonMask,
  decodeButtonMask,
  LINK_BUTTON_BITS,
  LinkCableSyncController
} from '../public/js/emulator/link-cable-sync.js';

test('computeLinkPacingFps keeps 60fps in wider deadband (±4) and smoothly slows/speeds on drift', () => {
  assert.equal(computeLinkPacingFps(100, 100), LINK_BASE_FPS);
  assert.equal(computeLinkPacingFps(104, 100), LINK_BASE_FPS);
  assert.equal(computeLinkPacingFps(96, 100), LINK_BASE_FPS);

  // Local ahead -> slows down gently
  assert.ok(computeLinkPacingFps(106, 100) < LINK_BASE_FPS);
  assert.ok(computeLinkPacingFps(115, 100) < computeLinkPacingFps(106, 100));
  assert.ok(computeLinkPacingFps(125, 100) < computeLinkPacingFps(115, 100));
  assert.ok(computeLinkPacingFps(145, 100) < computeLinkPacingFps(125, 100));
  assert.equal(computeLinkPacingFps(145, 100), 36);

  // Local behind -> speeds up gently
  assert.ok(computeLinkPacingFps(94, 100) > LINK_BASE_FPS);
  assert.ok(computeLinkPacingFps(85, 100) > computeLinkPacingFps(94, 100));
  assert.ok(computeLinkPacingFps(75, 100) > computeLinkPacingFps(85, 100));
  assert.ok(computeLinkPacingFps(55, 100) > computeLinkPacingFps(75, 100));
  assert.equal(computeLinkPacingFps(55, 100), 84);
});

test('LinkCableSyncController applies local & remote inputs on exact scheduled frames in deterministic order on both peers', () => {
  const p1Applied = [];
  const p2Applied = [];
  const p1SentInputs = [];
  const p2SentInputs = [];
  const p1Syncs = [];
  const p2Syncs = [];
  const p1FpsLog = [];
  const p2FpsLog = [];

  const ctrl1 = new LinkCableSyncController({
    localSlot: 1,
    inputDelayFrames: 3,
    applyButton: (slot, btn, state) => p1Applied.push({ frame: ctrl1.frame, slot, btn, state }),
    sendInput: (evt) => p1SentInputs.push(evt),
    sendFrameSync: (evt) => p1Syncs.push(evt),
    setTargetFps: (fps) => p1FpsLog.push(fps)
  });

  const ctrl2 = new LinkCableSyncController({
    localSlot: 2,
    inputDelayFrames: 3,
    applyButton: (slot, btn, state) => p2Applied.push({ frame: ctrl2.frame, slot, btn, state }),
    sendInput: (evt) => p2SentInputs.push(evt),
    sendFrameSync: (evt) => p2Syncs.push(evt),
    setTargetFps: (fps) => p2FpsLog.push(fps)
  });

  ctrl1.start('lnk-abc', { localSlot: 1, inputDelayFrames: 3 });
  ctrl2.start('lnk-abc', { localSlot: 2, inputDelayFrames: 3 });

  const stepBothOneLogicalFrame = () => {
    // 2 core videoFrameEnded callbacks per logical frame in 2-core lockstep
    ctrl1.onCoreVideoFrameEnded({ callbacksPerStep: 2 });
    ctrl1.onCoreVideoFrameEnded({ callbacksPerStep: 2 });
    ctrl2.onCoreVideoFrameEnded({ callbacksPerStep: 2 });
    ctrl2.onCoreVideoFrameEnded({ callbacksPerStep: 2 });
  };

  // Advance to frame 1
  stepBothOneLogicalFrame();
  assert.equal(ctrl1.frame, 1);
  assert.equal(ctrl2.frame, 1);

  // Both press buttons on frame 1 -> scheduled for frame 4
  const e1 = ctrl1.handleLocalInput('A', 'down');
  const e2 = ctrl2.handleLocalInput('Start', 'down');
  assert.equal(e1.frame, 4);
  assert.equal(e2.frame, 4);
  assert.equal(p1SentInputs.length, 1);
  assert.equal(p2SentInputs.length, 1);

  // Relay over network to opposite peer
  assert.equal(ctrl2.handleRemoteInput(p1SentInputs[0]), true);
  assert.equal(ctrl1.handleRemoteInput(p2SentInputs[0]), true);

  // Reject wrong sessionId and reject echoed local slot
  assert.equal(ctrl1.handleRemoteInput({ ...p2SentInputs[0], sessionId: 'other' }), false);
  assert.equal(ctrl1.handleRemoteInput({ ...p1SentInputs[0] }), false);

  // Frames 2 & 3 -> not yet applied
  stepBothOneLogicalFrame();
  stepBothOneLogicalFrame();
  assert.equal(p1Applied.length, 0);
  assert.equal(p2Applied.length, 0);

  // Frame 4 -> both peers apply slot 1 BEFORE slot 2 identically!
  stepBothOneLogicalFrame();
  assert.deepEqual(p1Applied, [
    { frame: 4, slot: 1, btn: 'A', state: 'down' },
    { frame: 4, slot: 2, btn: 'Start', state: 'down' }
  ]);
  assert.deepEqual(p2Applied, p1Applied);

  // Advance to LINK_FRAME_SYNC_INTERVAL -> heartbeat emitted
  while (ctrl1.frame < LINK_FRAME_SYNC_INTERVAL) {
    stepBothOneLogicalFrame();
  }
  assert.equal(p1Syncs.length, 1);
  assert.equal(p1Syncs[0].frame, LINK_FRAME_SYNC_INTERVAL);
  assert.equal(p1Syncs[0].slot, 1);

  // Advance to frame 45 to test drift pacing with matching remote frame numbers
  while (ctrl1.frame < 45) {
    stepBothOneLogicalFrame();
  }
  assert.equal(p1Syncs.length, 3);

  // Drift pacing: ctrl2 reports frame 30 while ctrl1 is at 45 -> ctrl1 slows down
  const paced = ctrl1.handleRemoteFrameSync({ sessionId: 'lnk-abc', slot: 2, frame: 30 });
  assert.ok(paced < LINK_BASE_FPS);
  assert.equal(p1FpsLog[p1FpsLog.length - 1], paced);
  const logLenAfterFirstChange = p1FpsLog.length;

  // Immediate small jitter within cooldown does NOT thrash setTargetFps
  const held = ctrl1.handleRemoteFrameSync({ sessionId: 'lnk-abc', slot: 2, frame: 37 });
  assert.equal(held, paced);
  assert.equal(p1FpsLog.length, logLenAfterFirstChange);

  // Returning to deadband restores 60fps immediately
  const restored = ctrl1.handleRemoteFrameSync({ sessionId: 'lnk-abc', slot: 2, frame: 44 });
  assert.equal(restored, LINK_BASE_FPS);

  // Reset releases all held buttons for both local and remote slots and restores 60fps
  ctrl1.reset({ releaseHeld: true });
  assert.ok(p1Applied.some((a) => a.slot === 1 && a.btn === 'A' && a.state === 'up'));
  assert.ok(p1Applied.some((a) => a.slot === 2 && a.btn === 'Start' && a.state === 'up'));
  assert.equal(p1FpsLog[p1FpsLog.length - 1], LINK_BASE_FPS);
});

test('CoopOverworldOverlay starts disabled by default and suppresses uninitialized/battle poses', async () => {
  const { CoopOverworldOverlay } = await import('../public/js/emulator/coop-overlay.js');
  let cleared = 0;
  let drew = 0;
  const fakeCanvas = {
    getContext: () => ({
      clearRect: () => { cleared++; },
      fillRect: () => { drew++; },
      strokeRect: () => { drew++; },
      fillText: () => { drew++; },
      measureText: (txt) => ({ width: txt.length * 5 }),
      imageSmoothingEnabled: false
    })
  };
  const overlay = new CoopOverworldOverlay(fakeCanvas);
  assert.equal(overlay.enabled, false);
  overlay.setLocalPose({ mapGroup: 0, mapNum: 0, x: 0, y: 0, inBattle: false });
  overlay.upsertPartnerPose('p2', 'pilk', { mapGroup: 0, mapNum: 0, x: 0, y: 0, inBattle: true });
  assert.equal(overlay.render(), false);
  assert.equal(drew, 0);

  // Even when explicitly enabled, uninitialized (0,0,0,0) pose must never render a floating sprite
  overlay.setEnabled(true);
  assert.equal(overlay.render(), false);
  assert.equal(drew, 0);
  assert.ok(cleared >= 0);

  // Valid overworld pose renders only when explicitly enabled
  overlay.setLocalPose({ mapGroup: 0, mapNum: 9, x: 5, y: 5, inBattle: false });
  overlay.upsertPartnerPose('p2', 'pilk', { mapGroup: 0, mapNum: 9, x: 6, y: 5, inBattle: false });
  overlay.render();
  assert.ok(drew > 0);
});

test('MgbaBridge allows Fast Forward up to 10x outside link and prioritizes module.getSave()', async () => {
  const { MgbaBridge } = await import('../public/js/emulator/mgba-bridge.js');
  const fakeCanvas = { focus: () => {}, addEventListener: () => {} };
  const bridge = new MgbaBridge(fakeCanvas, {});
  assert.equal(bridge.setFastForward(10), 10);
  assert.equal(bridge.setFastForward(99), 10);
  assert.equal(bridge.setFastForward(1), 1);
  assert.equal(bridge.cycleFastForward(), 2);
  assert.equal(bridge.cycleFastForward(), 3);
  assert.equal(bridge.cycleFastForward(), 4);
  assert.equal(bridge.cycleFastForward(), 6);
  assert.equal(bridge.cycleFastForward(), 8);
  assert.equal(bridge.cycleFastForward(), 10);
  assert.equal(bridge.cycleFastForward(), 1);

  // While linkCableActive, FF is locked to 1x
  bridge.linkCableActive = true;
  assert.equal(bridge.setFastForward(10), 1);
  bridge.linkCableActive = false;

  // readLocalSaveBytes pulls live SRAM from module.getSave() first and syncs active_rom.sav
  let writtenPath = null;
  let writtenBytes = null;
  let synced = false;
  bridge.mode = 'WASM';
  bridge.module = {
    getSave: () => new Uint8Array([1, 2, 3, 4]),
    FS: {
      writeFile: (p, data) => { writtenPath = p; writtenBytes = data; },
      readFile: () => new Uint8Array([9, 9])
    },
    FSSync: () => { synced = true; return Promise.resolve(); }
  };
  const save = bridge.readLocalSaveBytes();
  assert.deepEqual([...save], [1, 2, 3, 4]);
  assert.equal(writtenPath, '/data/saves/active_rom.sav');
  assert.deepEqual([...writtenBytes], [1, 2, 3, 4]);
  assert.equal(synced, true);
});

test('Gen3 species name parser detects 13-byte Quetzal stride instead of misreading Magikarp as Ffing or Goldeen as Voltorb', async () => {
  const {
    detectSpeciesNameStride,
    findSpeciesNamesOffsetAndStride,
    parseSpeciesNamesFromRom
  } = await import('../public/js/emulator/gen3-rom-parser.js');
  const { encodeGbaString } = await import('../public/js/data/routes-gen3.js');

  const stride = 13;
  const tableOff = 0x400;
  const rom = new Uint8Array(tableOff + 420 * stride);
  rom.fill(0xff);

  const writeName = (id, name) => {
    const encoded = encodeGbaString(name, stride);
    rom.set(encoded, tableOff + id * stride);
  };
  writeName(1, 'BULBASAUR');
  writeName(2, 'IVYSAUR');
  writeName(4, 'CHARMANDER');
  writeName(7, 'SQUIRTLE');
  writeName(25, 'PIKACHU');
  writeName(100, 'VOLTORB');
  writeName(109, 'KOFFING');
  writeName(118, 'GOLDEEN');
  writeName(129, 'MAGIKARP');

  assert.equal(detectSpeciesNameStride(rom, tableOff), 13);
  const found = findSpeciesNamesOffsetAndStride(rom, null, { speciesNamesOffset: tableOff });
  assert.deepEqual(found, { offset: tableOff, stride: 13 });

  const parsed = parseSpeciesNamesFromRom(rom, found.offset, found.stride);
  assert.equal(parsed.extractedFromRom, true);
  assert.equal(parsed.stride, 13);
  assert.equal(parsed.byNational[118], 'Goldeen');
  assert.equal(parsed.byNational[129], 'Magikarp');

  // Corrupt/unknown table layout must fall back cleanly without bundled copyrighted species names
  const junkRom = new Uint8Array(0x2000);
  junkRom.fill(0xbb); // 'A' repeated without terminators
  const fallback = parseSpeciesNamesFromRom(junkRom, 0x100);
  assert.equal(fallback.extractedFromRom, false);
  assert.equal(fallback.byInternal[118], 'Entidade #118');
  assert.equal(fallback.byInternal[129], 'Entidade #129');
});

test('MgbaBridge deduplicates setLinkTargetFps calls to prevent setCoreSettings micro-stutters', async () => {
  const { MgbaBridge } = await import('../public/js/emulator/mgba-bridge.js');
  const fakeCanvas = { focus: () => {}, addEventListener: () => {} };
  const bridge = new MgbaBridge(fakeCanvas, {});
  const calls = [];
  bridge.linkCableActive = true;
  bridge.module = {
    setCoreSettings: (cfg) => calls.push(cfg.baseFpsTarget)
  };
  assert.equal(bridge.setLinkTargetFps(60), true);
  assert.equal(bridge.setLinkTargetFps(60), true);
  assert.equal(bridge.setLinkTargetFps(58), true);
  assert.equal(bridge.setLinkTargetFps(58), true);
  assert.deepEqual(calls, [60, 58]);
});

test('Dual-core Link Cable heap scan disambiguates P1 vs P2 cores by SaveBlock2 trainer identity', async () => {
  const {
    extractGen3SaveIdentity,
    scanAllSaveBlockPairsInHeap,
    pickLinkCoreRegion,
    GEN3_EWRAM_LAYOUTS
  } = await import('../public/js/emulator/mgba-bridge.js');

  const emerald = GEN3_EWRAM_LAYOUTS.find((l) => l.version === 'emerald');
  const makeSav = (tid, nameBytes, saveIndex = 1) => {
    const sav = new Uint8Array(0x2000);
    const dv = new DataView(sav.buffer);
    sav.set(nameBytes, 0x00);
    dv.setUint32(0x0a, tid, true);
    dv.setUint16(0xff4, 0, true);
    dv.setUint32(0xff8, 0x08012025, true);
    dv.setUint32(0xffc, saveIndex, true);
    return sav;
  };

  const p1Name = [0xca, 0xcf, 0xcd, 0xff, 0xff, 0xff, 0xff, 0xff];
  const p2Name = [0xc0, 0xc1, 0xc2, 0xff, 0xff, 0xff, 0xff, 0xff];
  const id1 = extractGen3SaveIdentity(makeSav(0x11223344, p1Name, 5));
  const id2 = extractGen3SaveIdentity(makeSav(0x55667788, p2Name, 7));
  assert.equal(id1.trainerId, 0x11223344);
  assert.equal(id2.trainerId, 0x55667788);

  const heap = new Uint8Array(0xd0000);
  const dv = new DataView(heap.buffer);
  const setupCore = (ewramBase, iwramBase, tid, nameBytes, mapGroup, mapNum) => {
    const sb1 = 0x02025a00;
    const sb2 = 0x02024000;
    const storage = 0x02029000;
    dv.setUint32(iwramBase + emerald.sb1PtrOff, sb1, true);
    dv.setUint32(iwramBase + emerald.sb2PtrOff, sb2, true);
    dv.setUint32(iwramBase + emerald.storagePtrOff, storage, true);

    const sb1Local = ewramBase + (sb1 & 0x03ffff);
    dv.setUint16(sb1Local + 0x00, 10, true);
    dv.setUint16(sb1Local + 0x02, 12, true);
    heap[sb1Local + 0x04] = mapGroup;
    heap[sb1Local + 0x05] = mapNum;

    const sb2Local = ewramBase + (sb2 & 0x03ffff);
    heap.set(nameBytes, sb2Local);
    dv.setUint32(sb2Local + 0x0a, tid, true);
    heap[sb2Local + 0x14] = 0x02;
  };

  setupCore(0x10000, 0x50000, 0x11223344, p1Name, 0, 9);
  setupCore(0x70000, 0xb0000, 0x55667788, p2Name, 0, 1);

  const pairs = scanAllSaveBlockPairsInHeap(heap, 'emerald', null, { deep: false });
  assert.equal(pairs.length, 2);

  const pickedP1 = pickLinkCoreRegion(pairs, id1, id2, 1);
  const pickedP2 = pickLinkCoreRegion(pairs, id2, id1, 2);
  assert.equal(pickedP1.ewramBase, 0x10000);
  assert.equal(pickedP2.ewramBase, 0x70000);
});

test('Gen3MemoryMonitor.tick skips RAM option mutations while linkCableActive is true', async () => {
  const { Gen3MemoryMonitor } = await import('../public/js/emulator/gen3-memory.js');
  let writes = 0;
  const fakeBridge = {
    isReady: () => true,
    linkCableActive: true,
    readBytes: () => null,
    writeBytes: () => { writes++; }
  };
  const monitor = new Gen3MemoryMonitor(fakeBridge, 'emerald');
  monitor.enforceFastText = () => { writes++; };
  monitor.enforceSetMode = () => { writes++; };
  monitor.tick({ forceSetMode: true });
  assert.equal(writes, 0);

  fakeBridge.linkCableActive = false;
  monitor.tick({ forceSetMode: true });
  assert.equal(writes, 2);
});

test('Gen3 ROM parser supports Gen 4-9 expanded species, names, and wild encounters (national and legacy order)', async () => {
  const {
    detectSpeciesOrdering,
    parseSpeciesNamesFromRom,
    parseWildEncountersFromRom,
    mapSpeciesIdForOrdering,
    reverseMapSpeciesIdForOrdering,
    validateWildMonHeadersAt
  } = await import('../public/js/emulator/gen3-rom-parser.js');
  const { encodeGbaString } = await import('../public/js/data/routes-gen3.js');

  const stride = 13;
  const tableOff = 0x400;
  const rom = new Uint8Array(0x10000);
  rom.fill(0xff);
  const dv = new DataView(rom.buffer);

  const writeName = (id, name) => {
    rom.set(encodeGbaString(name, stride), tableOff + id * stride);
  };
  writeName(1, 'BULBASAUR');
  writeName(2, 'IVYSAUR');
  writeName(4, 'CHARMANDER');
  writeName(7, 'SQUIRTLE');
  writeName(25, 'PIKACHU');
  writeName(100, 'VOLTORB');
  writeName(109, 'KOFFING');
  writeName(118, 'GOLDEEN');
  writeName(129, 'MAGIKARP');
  writeName(252, 'TREECKO');
  writeName(255, 'TORCHIC');
  writeName(258, 'MUDKIP');
  // Fill 413..1025 with readable names so invalidStreak never trips before Pecharunt
  for (let i = 3; i <= 1025; i++) {
    if ([4, 7, 25, 100, 109, 118, 129, 252, 255, 258].includes(i)) continue;
    writeName(i, `MON${i}`);
  }
  writeName(448, 'LUCARIO');
  writeName(887, 'DRAGAPULT');
  writeName(1025, 'PECHARUNT');

  assert.equal(detectSpeciesOrdering(rom, tableOff, stride), 'national');
  const parsed = parseSpeciesNamesFromRom(rom, tableOff, stride);
  assert.equal(parsed.extractedFromRom, true);
  assert.equal(parsed.ordering, 'national');
  assert.equal(parsed.byNational[448], 'Lucario');
  assert.equal(parsed.byNational[887], 'Dragapult');
  assert.equal(parsed.byNational[1025], 'Pecharunt');

  // Legacy mapping for expanded IDs (412 -> 387 Turtwig, 1050 -> 1025 Pecharunt)
  assert.equal(mapSpeciesIdForOrdering(412, 'legacy'), 387);
  assert.equal(mapSpeciesIdForOrdering(1050, 'legacy'), 1025);
  assert.equal(reverseMapSpeciesIdForOrdering(1025, 'legacy'), 1050);

  // Wild encounter table containing Gen 9 species (1025 Pecharunt & 887 Dragapult) on Route 101 (group 0, num 16)
  const wildHeadersOff = 0x8000;
  const wildInfoOff = 0x8100;
  const wildTableOff = 0x8200;
  rom[wildHeadersOff + 0] = 0;  // mapGroup
  rom[wildHeadersOff + 1] = 16; // mapNum (Route 101)
  dv.setUint32(wildHeadersOff + 4, 0x08000000 + wildInfoOff, true);
  dv.setUint32(wildHeadersOff + 8, 0, true);
  dv.setUint32(wildHeadersOff + 12, 0, true);
  dv.setUint32(wildHeadersOff + 16, 0, true);
  // Terminator
  rom[wildHeadersOff + 20] = 0xff;
  rom[wildHeadersOff + 21] = 0xff;
  dv.setUint32(wildHeadersOff + 24, 0, true);
  dv.setUint32(wildHeadersOff + 28, 0, true);
  dv.setUint32(wildHeadersOff + 32, 0, true);
  dv.setUint32(wildHeadersOff + 36, 0, true);

  rom[wildInfoOff] = 20;
  dv.setUint32(wildInfoOff + 4, 0x08000000 + wildTableOff, true);
  for (let s = 0; s < 12; s++) {
    const e = wildTableOff + s * 4;
    rom[e] = 2;
    rom[e + 1] = 4;
    const sp = s < 6 ? 1025 : 887;
    dv.setUint16(e + 2, sp, true);
  }

  assert.equal(validateWildMonHeadersAt(rom, wildHeadersOff, 1, { allowExpanded: false }), 0);
  assert.equal(validateWildMonHeadersAt(rom, wildHeadersOff, 1, { allowExpanded: true }), 1);

  const enc = parseWildEncountersFromRom(
    rom,
    wildHeadersOff,
    'emerald',
    parsed.byNational,
    (id) => mapSpeciesIdForOrdering(id, 'national')
  );
  const route101 = enc.routesById[16];
  assert.ok(route101);
  assert.equal(route101.methods.land.length, 2);
  assert.equal(route101.methods.land[0].name, 'Pecharunt');
  assert.equal(route101.methods.land[1].name, 'Dragapult');
});

test('LinkCableSyncController defaults use 8-frame input delay and 15-frame heartbeat with catch-up barrier and late-input tracking', () => {
  assert.equal(DEFAULT_LINK_INPUT_DELAY_FRAMES, 8);
  assert.equal(LINK_FRAME_SYNC_INTERVAL, 15);
  assert.equal(MAX_LINK_LEAD_FRAMES, 14);
  assert.equal(LINK_CATCHUP_RESUME_FRAMES, 6);

  let pauses = 0;
  let resumes = 0;
  const catchupStates = [];
  const lateEvents = [];
  const ctrl = new LinkCableSyncController({
    localSlot: 1,
    catchupTimeoutMs: 5000,
    onPauseForCatchup: () => { pauses++; },
    onResumeFromCatchup: () => { resumes++; },
    onCatchupChange: (waiting) => catchupStates.push(waiting),
    onLateInput: (info) => lateEvents.push(info)
  });

  ctrl.start('lnk-sync', { localSlot: 1 });
  assert.equal(ctrl.inputDelayFrames, 8);

  const stepOne = () => {
    ctrl.onCoreVideoFrameEnded({ callbacksPerStep: 2 });
    ctrl.onCoreVideoFrameEnded({ callbacksPerStep: 2 });
  };
  for (let i = 0; i < 30; i++) stepOne();
  assert.equal(ctrl.frame, 30);

  // Remote is 15 frames behind (> 14) -> enters catch-up pause
  ctrl.handleRemoteFrameSync({ sessionId: 'lnk-sync', slot: 2, frame: 15 });
  assert.equal(ctrl.waitingForPartner, true);
  assert.equal(pauses, 1);
  assert.equal(resumes, 0);
  assert.deepEqual(catchupStates, [true]);

  // While waiting, frame must NOT advance
  stepOne();
  stepOne();
  assert.equal(ctrl.frame, 30);

  // Remote catches up only to diff = 10 (still > 6) -> stays paused
  ctrl.handleRemoteFrameSync({ sessionId: 'lnk-sync', slot: 2, frame: 20 });
  assert.equal(ctrl.waitingForPartner, true);
  assert.equal(resumes, 0);

  // Remote catches up to diff = 6 (<= 6) -> resumes cleanly
  ctrl.handleRemoteFrameSync({ sessionId: 'lnk-sync', slot: 2, frame: 24 });
  assert.equal(ctrl.waitingForPartner, false);
  assert.equal(resumes, 1);
  assert.deepEqual(catchupStates, [true, false]);

  // Frame advances again once resumed
  stepOne();
  assert.equal(ctrl.frame, 31);

  // Late remote input increments lateInputCount and lastLateDiff
  assert.equal(
    ctrl.handleRemoteInput({ sessionId: 'lnk-sync', slot: 2, frame: 27, button: 'A', state: 'down' }),
    true
  );
  assert.equal(ctrl.lateInputCount, 1);
  assert.equal(ctrl.lastLateDiff, 4);
  assert.equal(lateEvents.length, 1);

  // On-time remote input does NOT increment lateInputCount
  assert.equal(
    ctrl.handleRemoteInput({ sessionId: 'lnk-sync', slot: 2, frame: 35, button: 'B', state: 'down' }),
    true
  );
  assert.equal(ctrl.lateInputCount, 1);

  // Trigger catch-up pause again and confirm reset() clears waiting state, resumes, and resets counters
  ctrl.handleRemoteFrameSync({ sessionId: 'lnk-sync', slot: 2, frame: 10 });
  assert.equal(ctrl.waitingForPartner, true);
  ctrl.reset({ releaseHeld: false });
  assert.equal(ctrl.waitingForPartner, false);
  assert.equal(resumes, 2);
  assert.equal(ctrl.lateInputCount, 0);
  assert.equal(ctrl.lastLateDiff, 0);
});

test('MgbaBridge.pause({ releaseButtons: false }) preserves held buttons for catch-up pauses', async () => {
  const { MgbaBridge } = await import('../public/js/emulator/mgba-bridge.js');
  const fakeCanvas = { focus: () => {}, addEventListener: () => {} };
  const bridge = new MgbaBridge(fakeCanvas, {});
  const unpressed = [];
  let pausedCalls = 0;
  let resumedCalls = 0;
  bridge.mode = 'WASM';
  bridge.module = {
    buttonUnpress: (btn) => unpressed.push(btn),
    pauseGame: () => { pausedCalls++; },
    resumeGame: () => { resumedCalls++; }
  };
  bridge._activePressedButtons.add('Right');

  bridge.pause({ releaseButtons: false });
  assert.equal(pausedCalls, 1);
  assert.equal(bridge.isPaused, true);
  assert.equal(bridge._activePressedButtons.has('Right'), true);
  assert.equal(unpressed.length, 0);

  bridge.resume();
  assert.equal(resumedCalls, 1);
  assert.equal(bridge.isPaused, false);

  bridge.pause();
  assert.equal(bridge._activePressedButtons.size, 0);
  assert.equal(unpressed.length, 1);
});

test('detectLinkPositionMismatch flags real map/tile drift while ignoring battle, uninitialized, and 1-tile lag', () => {
  assert.deepEqual(
    detectLinkPositionMismatch({ mapGroup: 0, mapNum: 9, x: 10, y: 12 }, { mapGroup: 0, mapNum: 9, x: 10, y: 12 }),
    { mismatched: false, reason: null, tileDiff: 0 }
  );
  // 1-tile walking lag tolerated
  assert.deepEqual(
    detectLinkPositionMismatch({ mapGroup: 0, mapNum: 9, x: 11, y: 12 }, { mapGroup: 0, mapNum: 9, x: 10, y: 12 }),
    { mismatched: false, reason: null, tileDiff: 1 }
  );
  // 2+ tile drift flagged
  assert.deepEqual(
    detectLinkPositionMismatch({ mapGroup: 0, mapNum: 9, x: 13, y: 12 }, { mapGroup: 0, mapNum: 9, x: 10, y: 12 }),
    { mismatched: true, reason: 'tiles', tileDiff: 3 }
  );
  // Different map flagged immediately
  assert.deepEqual(
    detectLinkPositionMismatch({ mapGroup: 0, mapNum: 10, x: 5, y: 5 }, { mapGroup: 0, mapNum: 9, x: 5, y: 5 }),
    { mismatched: true, reason: 'map', tileDiff: Infinity }
  );
  // Ignored in battle or uninitialized
  assert.equal(
    detectLinkPositionMismatch({ mapGroup: 0, mapNum: 10, x: 5, y: 5, inBattle: true }, { mapGroup: 0, mapNum: 9, x: 5, y: 5 }).mismatched,
    false
  );
  assert.equal(
    detectLinkPositionMismatch({ mapGroup: 0, mapNum: 0, x: 0, y: 0 }, { mapGroup: 0, mapNum: 9, x: 5, y: 5 }).mismatched,
    false
  );
});

test('MgbaBridge.readRemoteCoreMapPos reads partner core coordinates and blocks raw default mGBA keys list', async () => {
  const { MgbaBridge, MGBA_DEFAULT_RAW_CODES, GEN3_EWRAM_LAYOUTS } = await import('../public/js/emulator/mgba-bridge.js');
  assert.equal(MGBA_DEFAULT_RAW_CODES.has('ArrowUp'), true);
  assert.equal(MGBA_DEFAULT_RAW_CODES.has('KeyZ'), true);

  const emerald = GEN3_EWRAM_LAYOUTS.find((l) => l.version === 'emerald');
  const fakeCanvas = { focus: () => {}, addEventListener: () => {} };
  const bridge = new MgbaBridge(fakeCanvas, {});
  const heap = new Uint8Array(0xa0000);
  const dv = new DataView(heap.buffer);
  const ewramBase = 0x10000;
  const iwramBase = 0x50000;
  const sb1 = 0x02025a00;
  dv.setUint32(iwramBase + emerald.sb1PtrOff, sb1, true);
  const sb1Local = ewramBase + (sb1 & 0x03ffff);
  dv.setUint16(sb1Local + 0x00, 14, true);
  dv.setUint16(sb1Local + 0x02, 7, true);
  heap[sb1Local + 0x04] = 0;
  heap[sb1Local + 0x05] = 9;

  bridge.module = { HEAPU8: heap };
  bridge.linkCableActive = true;
  bridge.remoteEwramBase = ewramBase;
  bridge.remoteIwramBase = iwramBase;
  bridge.detectedLayout = emerald;

  assert.deepEqual(bridge.readRemoteCoreMapPos(), { mapGroup: 0, mapNum: 9, x: 14, y: 7 });

  bridge.linkCableActive = false;
  assert.equal(bridge.readRemoteCoreMapPos(), null);
});

test('strictLockstep synchronizes two peers frame-by-frame with Frame-0 start barrier, tap latch, and exact mask barrier wait/resume', () => {
  assert.equal(encodeButtonMask(new Set(['Right', 'A'])), LINK_BUTTON_BITS.Right | LINK_BUTTON_BITS.A);
  assert.deepEqual(decodeButtonMask(LINK_BUTTON_BITS.Right | LINK_BUTTON_BITS.A), ['Right', 'A']);

  const p1Applied = [];
  const p2Applied = [];
  const p1Frames = [];
  const p2Frames = [];
  let p1Pauses = 0;
  let p1Resumes = 0;
  let p2Resumes = 0;

  const ctrl1 = new LinkCableSyncController({
    localSlot: 1,
    applyButton: (slot, btn, state) => p1Applied.push({ frame: ctrl1.frame, slot, btn, state }),
    sendInputFrame: (evt) => p1Frames.push(evt),
    onPauseForCatchup: () => { p1Pauses++; },
    onResumeFromCatchup: () => { p1Resumes++; }
  });
  const ctrl2 = new LinkCableSyncController({
    localSlot: 2,
    applyButton: (slot, btn, state) => p2Applied.push({ frame: ctrl2.frame, slot, btn, state }),
    sendInputFrame: (evt) => p2Frames.push(evt),
    onResumeFromCatchup: () => { p2Resumes++; }
  });

  ctrl1.start('lnk-strict', { localSlot: 1, inputDelayFrames: 3, strictLockstep: true, waitForStartBarrier: true });
  ctrl2.start('lnk-strict', { localSlot: 2, inputDelayFrames: 3, strictLockstep: true, waitForStartBarrier: true });

  const stepOne = (c) => {
    c.onCoreVideoFrameEnded({ callbacksPerStep: 2 });
    c.onCoreVideoFrameEnded({ callbacksPerStep: 2 });
  };

  // Start barrier prevents advancing before LINK_CORE_GO
  stepOne(ctrl1);
  stepOne(ctrl2);
  assert.equal(ctrl1.frame, 0);
  assert.equal(ctrl2.frame, 0);
  assert.equal(p1Frames.length, 0);

  // Release start barrier simultaneously on both
  assert.equal(ctrl1.releaseStartBarrier(), true);
  assert.equal(ctrl2.releaseStartBarrier(), true);
  assert.equal(p1Resumes, 1);
  assert.equal(p2Resumes, 1);
  assert.equal(p1Frames.length, 1);
  assert.equal(p1Frames[0].frame, 3);
  assert.equal(p1Frames[0].mask, 0);

  // Relay initial frame 3 masks
  assert.equal(ctrl2.handleRemoteInputFrame(p1Frames.shift()), true);
  assert.equal(ctrl1.handleRemoteInputFrame(p2Frames.shift()), true);

  // Advance frames 1 & 2 (pre-filled); ctrl1 taps A (down+up within 1 frame!) before frame 1
  ctrl1.handleLocalInput('A', 'down');
  ctrl1.handleLocalInput('A', 'up');
  ctrl2.handleLocalInput('Right', 'down');
  stepOne(ctrl1); // sends frame 4 (with tapped A) & commits frame 1
  stepOne(ctrl2); // sends frame 4 (with held Right) & commits frame 1
  assert.equal(ctrl1.frame, 1);
  assert.equal(ctrl2.frame, 1);
  assert.equal(p1Frames[0].mask, LINK_BUTTON_BITS.A);
  assert.equal(p2Frames[0].mask, LINK_BUTTON_BITS.Right);

  // Deliver frame 4 to ctrl2, HOLD frame 4 away from ctrl1 to test strict barrier pause!
  assert.equal(ctrl2.handleRemoteInputFrame(p1Frames.shift()), true);
  const delayedFrame4FromP2 = p2Frames.shift();

  // Advance frames 2 & 3 on both (pre-filled + relayed frame 3)
  stepOne(ctrl1); // sends frame 5 (mask 0, tap cleared!), commits frame 2
  stepOne(ctrl2); // sends frame 5 (Right held), commits frame 2
  stepOne(ctrl1); // sends frame 6, commits frame 3
  stepOne(ctrl2); // sends frame 6, commits frame 3
  assert.equal(ctrl1.frame, 3);
  assert.equal(ctrl2.frame, 3);

  // Frame 4 on ctrl1 MUST PAUSE because delayedFrame4FromP2 hasn't arrived yet!
  stepOne(ctrl1);
  assert.equal(ctrl1.frame, 3);
  assert.equal(ctrl1.waitingForPartner, true);
  assert.equal(p1Pauses, 1);
  // Extra callbacks while paused do not advance frame or re-send frame 7
  const sentBefore = p1Frames.length;
  stepOne(ctrl1);
  assert.equal(ctrl1.frame, 3);
  assert.equal(p1Frames.length, sentBefore);

  // Frame 4 on ctrl2 succeeds because ctrl1's frame 4 already arrived
  stepOne(ctrl2);
  assert.equal(ctrl2.frame, 4);

  // Now delayedFrame4FromP2 arrives on ctrl1 -> immediately unblocks, commits frame 4, matches ctrl2 bit-for-bit!
  assert.equal(ctrl1.handleRemoteInputFrame(delayedFrame4FromP2), true);
  assert.equal(ctrl1.frame, 4);
  assert.equal(ctrl1.waitingForPartner, false);
  assert.equal(p1Resumes, 2);
  assert.deepEqual(p1Applied, [
    { frame: 4, slot: 1, btn: 'A', state: 'down' },
    { frame: 4, slot: 2, btn: 'Right', state: 'down' }
  ]);
  assert.deepEqual(p2Applied, p1Applied);

  // Verify no duplicate frames were emitted by ctrl1
  const sentFrameNums = p1Frames.map((f) => f.frame);
  assert.equal(new Set(sentFrameNums).size, sentFrameNums.length);

  // Clean reset clears barrier state
  ctrl1.reset({ releaseHeld: false });
  ctrl2.reset({ releaseHeld: false });
  assert.equal(ctrl1.strictLockstep, false);
  assert.equal(ctrl1.startBarrierPending, false);
});





