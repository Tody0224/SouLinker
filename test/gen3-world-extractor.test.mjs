import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clearGen3CustomPack,
  encodeGbaString,
  getRoutesForGame,
  registerGen3CustomPack,
} from '../public/js/data/routes-gen3.js';
import {
  clearRadarDataPack,
  getLocationItems,
  importRadarDataPack,
} from '../public/js/data/radar-datapack.js';
import { Gen3RomCatalog } from '../public/js/emulator/gen3-rom-parser.js';
import {
  extractGen3WorldRadarFromRom,
  formatRomLabelCase,
} from '../public/js/emulator/gen3-world-extractor.js';

function writeU16(buf, off, val) {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
}

function writeU32(buf, off, val) {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
  buf[off + 2] = (val >>> 16) & 0xff;
  buf[off + 3] = (val >>> 24) & 0xff;
}

function writeAscii(buf, off, str) {
  for (let i = 0; i < str.length; i++) {
    buf[off + i] = str.charCodeAt(i);
  }
}

function writeGbaText(buf, off, text, maxLen) {
  const encoded = encodeGbaString(text, maxLen);
  buf.set(encoded, off);
}

/**
 * Builds a synthetic clean-room 32-bit ROM containing:
 *  - GBA header (BPRE or BPEE)
 *  - gItems (44-byte structs with names + prices)
 *  - Region map section names (Profile B u32[] or Profile A 8-byte entries)
 *  - gMapGroups -> MapHeader -> MapEvents with:
 *      * Ground item ball bytecode (0x1A 0x00 0x80 <id> 0x1A 0x01 0x80 <qty> 0x09 0x01)
 *      * Shop mart bytecode (0x86 <ptr>)
 *      * NPC gift bytecode (0x2B <flag> 0x1A 0x00 0x80 <id> 0x1A 0x01 0x80 <qty> 0x09 0x00)
 *      * Hidden item BgEvent (kind === 7)
 */
function buildSyntheticWorldRom({
  gameCode = 'BPRE',
  shifted = false,
  slNet = false,
} = {}) {
  const isProfileB = gameCode === 'BPRE';
  const romSize = shifted ? 0x200000 : 0x600000;
  const rom = new Uint8Array(romSize);

  writeAscii(rom, 0xa0, 'SYNTHETIC32');
  writeAscii(rom, 0xac, gameCode);
  rom[0xbc] = 0;

  if (slNet) {
    writeAscii(rom, 0x10000, 'SLNET001');
  }

  // Offsets: either exact vanilla profile offsets OR shifted offsets to test heuristic scanners
  const itemsOff = shifted ? 0x020000 : (isProfileB ? 0x003db028 : 0x005839a0);
  const mapSecOff = shifted ? 0x040000 : (isProfileB ? 0x003f1cac : 0x005a147c);
  const mapGroupsOff = shifted ? 0x060000 : (isProfileB ? 0x003526a8 : 0x00486578);
  const stringsPoolStart = shifted ? 0x080000 : 0x005c0000;
  const mapDataStart = shifted ? 0x0a0000 : 0x005d0000;

  // 1. Populate gItems (15 items, 44 bytes each)
  const itemDefs = [
    [0, 'NONE', 0],
    [1, 'ALPHA ORB', 200],
    [2, 'SUPER ORB', 600],
    [3, 'HYPER ORB', 1200],
    [4, 'HEAL TONIC', 300],
    [5, 'ANTIDOTE', 100],
    [6, 'BURN SALVE', 250],
    [7, 'ICE SALVE', 250],
    [8, 'WAKE HERB', 250],
    [9, 'SPARK CURE', 200],
    [10, 'FULL TONIC', 3000],
    [11, 'STAR SHARD', 4900],
  ];
  for (const [id, name, price] of itemDefs) {
    const base = itemsOff + id * 44;
    writeGbaText(rom, base, name, 14);
    writeU16(rom, base + 0x0e, id);
    writeU16(rom, base + 0x10, price);
  }

  // 2. Populate Region Map Section Names
  let strCursor = stringsPoolStart;
  const secCount = isProfileB ? 50 : 60;
  for (let i = 0; i < secCount; i++) {
    const label =
      i === 0 ? 'START VILLAGE'
        : i === 1 ? 'NORTH VALLEY'
          : i === 13 ? 'TRAIL ONE'
            : i === 16 ? 'COAST TOWN'
              : `SECTOR ${String(i + 1).padStart(2, '0')} AREA`;
    const target = strCursor;
    writeGbaText(rom, target, label, 24);
    strCursor += 28;

    if (isProfileB) {
      writeU32(rom, mapSecOff + i * 4, 0x08000000 + target);
    } else {
      const eOff = mapSecOff + i * 8;
      rom[eOff] = i % 20;
      rom[eOff + 1] = Math.floor(i / 20);
      rom[eOff + 2] = 1;
      rom[eOff + 3] = 1;
      writeU32(rom, eOff + 4, 0x08000000 + target);
    }
  }

  // 3. Populate gMapGroups + valid MapHeaders + rich MapEvents on target map
  const groupCount = isProfileB ? 43 : 34;
  let dataCursor = mapDataStart;
  const dummyLayoutOff = dataCursor;
  dataCursor += 32;

  const targetGroup = isProfileB ? 3 : 0;
  const targetMapNum = isProfileB ? 0 : 9;
  const targetMapSecId = isProfileB ? 88 : 0; // Start Village

  // Create rich events for (targetGroup, targetMapNum)
  const groundScriptOff = dataCursor;
  // copyvarifnotzero 0x8000, itemId(4 = Heal Tonic); copyvarifnotzero 0x8001, qty(2); callstd 1
  rom.set([0x1a, 0x00, 0x80, 0x04, 0x00, 0x1a, 0x01, 0x80, 0x02, 0x00, 0x09, 0x01, 0x02], groundScriptOff);
  dataCursor += 24;

  const shopListOff = dataCursor;
  writeU16(rom, shopListOff + 0, 1); // Alpha Orb (200)
  writeU16(rom, shopListOff + 2, 4); // Heal Tonic (300)
  writeU16(rom, shopListOff + 4, 0); // terminator
  dataCursor += 16;

  const shopScriptOff = dataCursor;
  rom[shopScriptOff] = 0x6a; // lock
  rom[shopScriptOff + 1] = 0x86; // pokemart
  writeU32(rom, shopScriptOff + 2, 0x08000000 + shopListOff);
  rom[shopScriptOff + 6] = 0x02; // end
  dataCursor += 16;

  const giftScriptOff = dataCursor;
  // checkflag 0x0250; copyvarifnotzero 0x8000, 11 (Star Shard); copyvarifnotzero 0x8001, 1; callstd 0
  rom.set([0x2b, 0x50, 0x02, 0x1a, 0x00, 0x80, 0x0b, 0x00, 0x1a, 0x01, 0x80, 0x01, 0x00, 0x09, 0x00, 0x02], giftScriptOff);
  dataCursor += 24;

  const objEventsOff = dataCursor;
  // Obj 0: Ground Item Ball at (10, 12), flag 0x00A1
  writeU16(rom, objEventsOff + 0 * 24 + 0x04, 10);
  writeU16(rom, objEventsOff + 0 * 24 + 0x06, 12);
  writeU32(rom, objEventsOff + 0 * 24 + 0x10, 0x08000000 + groundScriptOff);
  writeU16(rom, objEventsOff + 0 * 24 + 0x14, 0x00a1);
  // Obj 1: Shop Clerk at (6, 4)
  writeU16(rom, objEventsOff + 1 * 24 + 0x04, 6);
  writeU16(rom, objEventsOff + 1 * 24 + 0x06, 4);
  writeU32(rom, objEventsOff + 1 * 24 + 0x10, 0x08000000 + shopScriptOff);
  // Obj 2: Gift NPC at (15, 8)
  writeU16(rom, objEventsOff + 2 * 24 + 0x04, 15);
  writeU16(rom, objEventsOff + 2 * 24 + 0x06, 8);
  writeU32(rom, objEventsOff + 2 * 24 + 0x10, 0x08000000 + giftScriptOff);
  dataCursor += 3 * 24;

  const bgEventsOff = dataCursor;
  // Bg 0: Hidden item (kind = 7) at (20, 18), itemId = 10 (Full Tonic), flagOffset = 5, qty = 3, underfoot = 1
  writeU16(rom, bgEventsOff + 0x00, 20);
  writeU16(rom, bgEventsOff + 0x02, 18);
  rom[bgEventsOff + 0x05] = 7;
  const hiddenData = (10 & 0xffff) | ((5 & 0xff) << 16) | ((3 & 0x7f) << 24) | (1 << 31);
  writeU32(rom, bgEventsOff + 0x08, hiddenData >>> 0);
  dataCursor += 16;

  const targetEventsOff = dataCursor;
  rom[targetEventsOff + 0] = 3; // objCount
  rom[targetEventsOff + 3] = 1; // bgCount
  writeU32(rom, targetEventsOff + 0x04, 0x08000000 + objEventsOff);
  writeU32(rom, targetEventsOff + 0x10, 0x08000000 + bgEventsOff);
  dataCursor += 24;

  const targetHeaderOff = dataCursor;
  writeU32(rom, targetHeaderOff + 0x00, 0x08000000 + dummyLayoutOff);
  writeU32(rom, targetHeaderOff + 0x04, 0x08000000 + targetEventsOff);
  rom[targetHeaderOff + 0x14] = targetMapSecId;
  dataCursor += 32;

  const genericHeaderOff = dataCursor;
  writeU32(rom, genericHeaderOff + 0x00, 0x08000000 + dummyLayoutOff);
  rom[genericHeaderOff + 0x14] = isProfileB ? 89 : 1;
  dataCursor += 32;

  for (let g = 0; g < groupCount; g++) {
    const groupArrOff = dataCursor;
    const count = g === targetGroup ? targetMapNum + 1 : 1;
    for (let n = 0; n < count; n++) {
      const hdr = g === targetGroup && n === targetMapNum ? targetHeaderOff : genericHeaderOff;
      writeU32(rom, groupArrOff + n * 4, 0x08000000 + hdr);
    }
    writeU32(rom, mapGroupsOff + g * 4, 0x08000000 + groupArrOff);
    dataCursor += count * 4 + 4;
  }

  return rom;
}

test('formatRomLabelCase formats ALL-CAPS ROM labels cleanly', () => {
  assert.equal(formatRomLabelCase('ROUTE 1'), 'Route 1');
  assert.equal(formatRomLabelCase('MT. MOON B2F'), 'Mt. Moon B2F');
  assert.equal(formatRomLabelCase('S.S. ANNE'), 'S.S. Anne');
  assert.equal(formatRomLabelCase('Already Mixed'), 'Already Mixed');
});

test('Gen3RomCatalog extracts Profile B route names, items, ground balls, hidden items, NPC gifts, and shops automatically from ROM', () => {
  clearGen3CustomPack();
  clearRadarDataPack();
  try {
    const rom = buildSyntheticWorldRom({ gameCode: 'BPRE', shifted: false });
    const catalog = new Gen3RomCatalog(rom, 'synthetic-b.gba');

    assert.equal(catalog.worldFromRom, true);
    assert.equal(catalog.routeNamesById[88], 'Start Village');
    assert.equal(catalog.routeNamesById[89], 'North Valley');
    assert.equal(catalog.routeNamesById[101], 'Trail One');
    assert.equal(catalog.itemsById[1].name, 'Alpha Orb');
    assert.equal(catalog.itemsById[1].price, 200);

    // Wire directly into live route & radar registries (zero JSON files!)
    registerGen3CustomPack({ name: catalog.header.gameName, routes: catalog.routeNamesById });
    importRadarDataPack(catalog.worldRadar);

    const route88 = getRoutesForGame('firered').find((r) => r.id === 88);
    assert.equal(route88.name, 'Start Village');

    const loc = getLocationItems(3, 0);
    assert.equal(loc.sectionName, 'Start Village');
    assert.equal(loc.ground.length, 1);
    assert.deepEqual(
      { item: loc.ground[0].item, qty: loc.ground[0].qty, x: loc.ground[0].x, y: loc.ground[0].y, flag: loc.ground[0].flag },
      { item: 'Heal Tonic', qty: 2, x: 10, y: 12, flag: 0x00a1 }
    );

    assert.equal(loc.hidden.length, 1);
    assert.equal(loc.hidden[0].item, 'Full Tonic');
    assert.equal(loc.hidden[0].flag, 0x3e8 + 5);
    assert.equal(loc.hidden[0].qty, 3);
    assert.equal(loc.hidden[0].underfoot, true);

    assert.equal(loc.npcs.length, 1);
    assert.equal(loc.npcs[0].item, 'Star Shard');
    assert.equal(loc.npcs[0].flag, 0x0250);

    assert.equal(loc.shops.length, 1);
    assert.equal(loc.shops[0].items.length, 2);
    assert.equal(loc.shops[0].items[0].item, 'Alpha Orb');
    assert.equal(loc.shops[0].items[0].price, 200);
    assert.equal(loc.shops[0].items[1].item, 'Heal Tonic');
    assert.equal(loc.shops[0].items[1].price, 300);

    catalog.dispose();
  } finally {
    clearGen3CustomPack();
    clearRadarDataPack();
  }
});

test('Heuristic scanner automatically locates shifted world tables in SLNET / repointed ROMs', () => {
  const rom = buildSyntheticWorldRom({ gameCode: 'BPRE', shifted: true, slNet: true });
  const catalog = new Gen3RomCatalog(rom, 'coop-slnet.gba');

  assert.equal(catalog.header.isFireRedSlNet, true);
  assert.equal(catalog.worldFromRom, true);
  assert.equal(catalog.routeNamesById[88], 'Start Village');
  assert.equal(catalog.worldRadarStats.ground, 1);
  assert.equal(catalog.worldRadarStats.hidden, 1);
  assert.equal(catalog.worldRadarStats.npcs, 1);
  assert.equal(catalog.worldRadarStats.shops, 1);
  catalog.dispose();
});

test('Gen3RomCatalog extracts Profile A (BPEE) route names and 0x1F4-based hidden items automatically', () => {
  const rom = buildSyntheticWorldRom({ gameCode: 'BPEE', shifted: false });
  const world = extractGen3WorldRadarFromRom(rom, null, 'emerald');

  assert.equal(world.extractedFromRom, true);
  assert.equal(world.routeNamesById[0], 'Start Village');
  assert.equal(world.routeNamesById[16], 'Coast Town');
  assert.equal(world.radarPack.maps['0:9'].sectionName, 'Start Village');

  const sec0 = world.radarPack.sections.SEC_0;
  assert.equal(sec0.ground.length, 1);
  assert.equal(sec0.hidden.length, 1);
  assert.equal(sec0.hidden[0].flag, 0x1f4 + 5);
  assert.equal(sec0.hidden[0].qty, 1);
  assert.equal(sec0.hidden[0].underfoot, false);
  assert.equal(sec0.shops.length, 1);
  assert.equal(sec0.npcs.length, 1);
});
