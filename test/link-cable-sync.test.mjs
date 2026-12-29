import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LINK_BASE_FPS,
  LINK_FRAME_SYNC_INTERVAL,
  computeLinkPacingFps,
  LinkCableSyncController
} from '../public/js/emulator/link-cable-sync.js';

test('computeLinkPacingFps keeps 60fps in deadband and smoothly slows/speeds on drift', () => {
  assert.equal(computeLinkPacingFps(100, 100), LINK_BASE_FPS);
  assert.equal(computeLinkPacingFps(101, 100), LINK_BASE_FPS);
  assert.equal(computeLinkPacingFps(99, 100), LINK_BASE_FPS);

  // Local ahead -> slows down
  assert.ok(computeLinkPacingFps(103, 100) < LINK_BASE_FPS);
  assert.ok(computeLinkPacingFps(108, 100) < computeLinkPacingFps(103, 100));
  assert.ok(computeLinkPacingFps(125, 100) < computeLinkPacingFps(108, 100));
  assert.equal(computeLinkPacingFps(125, 100), 36);

  // Local behind -> speeds up
  assert.ok(computeLinkPacingFps(97, 100) > LINK_BASE_FPS);
  assert.ok(computeLinkPacingFps(92, 100) > computeLinkPacingFps(97, 100));
  assert.ok(computeLinkPacingFps(75, 100) > computeLinkPacingFps(92, 100));
  assert.equal(computeLinkPacingFps(75, 100), 84);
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

  // Drift pacing: ctrl2 reports frame 5 while ctrl1 is at 15 -> ctrl1 slows down
  const paced = ctrl1.handleRemoteFrameSync({ sessionId: 'lnk-abc', slot: 2, frame: 5 });
  assert.ok(paced < LINK_BASE_FPS);
  assert.equal(p1FpsLog[p1FpsLog.length - 1], paced);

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

  // Corrupt/unknown table layout must fall back cleanly to built-in SPECIES_NAMES
  const junkRom = new Uint8Array(0x2000);
  junkRom.fill(0xbb); // 'A' repeated without terminators
  const fallback = parseSpeciesNamesFromRom(junkRom, 0x100);
  assert.equal(fallback.extractedFromRom, false);
  assert.equal(fallback.byNational[118], 'Goldeen');
  assert.equal(fallback.byNational[129], 'Magikarp');
});


