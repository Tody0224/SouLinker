/**
 * Clean-room binary world extractor for 32-bit Gen 3 handheld ROMs.
 * Reads region section labels, item tables, map headers, ground/hidden items,
 * NPC gifts, and shop inventories directly from the user's loaded ROM bytes
 * using pure numeric struct layouts, 8-bit charmap decoding, and bytecode opcodes.
 * Zero static game catalogs or protected strings are bundled.
 */

import { decodeGbaString } from '../data/routes-gen3.js';

const PROFILE_B_GROUP_SIZES = [
  5, 123, 60, 66, 4, 6, 8, 10, 6, 7, 20, 10, 8, 2, 10, 4, 2, 2, 2, 1, 1,
  2, 2, 3, 2, 3, 2, 1, 1, 1, 1, 7, 5, 5, 8, 8, 5, 5, 1, 1, 1, 2, 1
];

const PROFILE_A_GROUP_SIZES = [
  57, 5, 5, 6, 7, 8, 9, 7, 7, 14, 8, 17, 10, 23, 13, 15, 15, 2, 2, 2, 3,
  1, 1, 1, 108, 61, 89, 2, 1, 13, 1, 1, 3, 1
];

const KNOWN_ITEM_TABLE_OFFSETS = {
  profileB: [0x003db028, 0x003db098, 0x003dae64, 0x003daed4],
  profileA: [0x005839a0]
};

const KNOWN_MAPSEC_NAME_OFFSETS = {
  profileB: [0x003f1cac, 0x003f1d1c, 0x003f1b88, 0x003f1bf8],
  profileA: [0x005a147c]
};

const KNOWN_MAP_GROUPS_OFFSETS = {
  profileB: [0x003526a8, 0x00352718, 0x003524e4, 0x00352554],
  profileA: [0x00486578]
};

function readU16(rom, off) {
  return rom[off] | (rom[off + 1] << 8);
}

function readS16(rom, off) {
  const v = readU16(rom, off);
  return v >= 0x8000 ? v - 0x10000 : v;
}

function readU32(rom, off) {
  return (rom[off] | (rom[off + 1] << 8) | (rom[off + 2] << 16) | (rom[off + 3] << 24)) >>> 0;
}

function ptrToOffset(ptr, romLength) {
  if (ptr < 0x08000000 || ptr >= 0x0a000000) return -1;
  const off = ptr - 0x08000000;
  return off >= 0 && off < romLength ? off : -1;
}

function isProfileBVersion(gameVersion) {
  return gameVersion === 'firered' || gameVersion === 'firered_slnet';
}

/**
 * Formats an uppercase ROM label into readable Title Case while keeping
 * dotted abbreviations and short numerals intact.
 */
export function formatRomLabelCase(raw) {
  const clean = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean !== clean.toUpperCase()) return clean;
  return clean
    .toLowerCase()
    .replace(/(^|[\s\-.\/'])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase())
    .replace(/\b(Ii|Iii|Iv|Vi|Vii|Viii|Ix|B1f|B2f|B3f|B4f|1f|2f|3f|4f|5f|6f|7f|8f|9f|10f|11f)\b/g, (m) => m.toUpperCase());
}

/**
 * Reads a null/0xFF-terminated 8-bit GBA string at `offset` up to `maxLen` bytes.
 * Returns null if no 0xFF terminator is found or decoded text is unreadable.
 */
function readCleanGbaLabel(rom, offset, maxLen = 28) {
  if (offset < 0 || offset >= rom.length) return null;
  const limit = Math.min(rom.length, offset + maxLen);
  let term = -1;
  for (let i = offset; i < limit; i++) {
    if (rom[i] === 0xff) {
      term = i;
      break;
    }
  }
  if (term <= offset) return null;
  const decoded = decodeGbaString(rom.subarray(offset, term));
  if (decoded.length < 2 || decoded.length > maxLen) return null;
  if (decoded.includes('?')) return null;
  if (!/[A-Za-z]/.test(decoded)) return null;
  return decoded;
}

// ---------------------------------------------------------------------------
// 1. Item Table Extraction (44-byte structs: name[14], u16 itemId, u16 price)
// ---------------------------------------------------------------------------

function validateItemTableAt(rom, offset) {
  if (offset < 0 || offset + 44 * 12 > rom.length) return false;
  let readableNames = 0;
  for (let i = 0; i < 10; i++) {
    const entryOff = offset + i * 44;
    if (readU16(rom, entryOff + 0x0e) !== i) return false;
    if (i > 0) {
      const label = readCleanGbaLabel(rom, entryOff, 14);
      if (label && label.length >= 3) readableNames++;
    }
  }
  return readableNames >= 7;
}

export function findItemsTableOffset(rom, profile, gameVersion = 'emerald') {
  if (!rom || rom.length < 44 * 16) return -1;

  const candidates = [];
  if (profile?.itemsOffset >= 0) candidates.push(profile.itemsOffset);
  const bucket = isProfileBVersion(gameVersion)
    ? KNOWN_ITEM_TABLE_OFFSETS.profileB
    : KNOWN_ITEM_TABLE_OFFSETS.profileA;
  for (const off of bucket) {
    if (!candidates.includes(off)) candidates.push(off);
  }

  for (const off of candidates) {
    if (validateItemTableAt(rom, off)) return off;
  }

  // Structural heuristic: scan 4-byte aligned ROM for 10 consecutive 44-byte structs
  // with sequential itemId 0..9 at +0x0E and clean 8-bit labels at +0x00.
  const limit = rom.length - 44 * 12;
  for (let off = 0x100; off <= limit; off += 4) {
    if (readU16(rom, off + 0x0e) !== 0) continue;
    if (readU16(rom, off + 44 + 0x0e) !== 1) continue;
    if (readU16(rom, off + 88 + 0x0e) !== 2) continue;
    if (validateItemTableAt(rom, off)) return off;
  }
  return -1;
}

export function extractGen3ItemsFromRom(rom, profile, gameVersion = 'emerald') {
  const offset = findItemsTableOffset(rom, profile, gameVersion);
  const items = {};
  let count = 0;
  if (offset < 0) return { offset: -1, items, count: 0 };

  for (let idx = 1; idx <= 600; idx++) {
    const entryOff = offset + idx * 44;
    if (entryOff + 44 > rom.length) break;
    const itemId = readU16(rom, entryOff + 0x0e);
    if (itemId !== idx) break;
    const rawName = readCleanGbaLabel(rom, entryOff, 14);
    if (!rawName) continue;
    const price = readU16(rom, entryOff + 0x10);
    items[idx] = {
      id: idx,
      name: formatRomLabelCase(rawName),
      price
    };
    count++;
  }
  return { offset, items, count };
}

// ---------------------------------------------------------------------------
// 2. Region Map Section Names Extraction (Route & Area Names)
// ---------------------------------------------------------------------------

function validateProfileBSectionNamesAt(rom, offset, minCount = 30) {
  if (offset < 0 || offset + minCount * 4 > rom.length) return 0;
  const distinct = new Set();
  let valid = 0;
  for (let i = 0; i < 115; i++) {
    const pOff = offset + i * 4;
    if (pOff + 4 > rom.length) break;
    const target = ptrToOffset(readU32(rom, pOff), rom.length);
    if (target < 0) break;
    const label = readCleanGbaLabel(rom, target, 28);
    if (!label) break;
    valid++;
    distinct.add(label);
  }
  return valid >= minCount && distinct.size >= Math.min(20, Math.floor(minCount * 0.7)) ? valid : 0;
}

function validateProfileASectionEntriesAt(rom, offset, minCount = 40) {
  if (offset < 0 || offset + minCount * 8 > rom.length) return 0;
  const distinct = new Set();
  let valid = 0;
  for (let i = 0; i < 215; i++) {
    const eOff = offset + i * 8;
    if (eOff + 8 > rom.length) break;
    const x = rom[eOff];
    const y = rom[eOff + 1];
    const w = rom[eOff + 2];
    const h = rom[eOff + 3];
    if (x > 32 || y > 32 || w > 16 || h > 16) break;
    const target = ptrToOffset(readU32(rom, eOff + 4), rom.length);
    if (target < 0) break;
    const label = readCleanGbaLabel(rom, target, 28);
    if (!label) break;
    valid++;
    distinct.add(label);
  }
  return valid >= minCount && distinct.size >= Math.min(25, Math.floor(minCount * 0.6)) ? valid : 0;
}

export function extractGen3RouteNamesFromRom(rom, profile, gameVersion = 'emerald') {
  const routeNamesById = {};
  if (!rom || rom.length < 0x100) {
    return { offset: -1, routeNamesById, count: 0 };
  }

  const profileB = isProfileBVersion(gameVersion);

  if (profileB) {
    const candidates = [];
    if (profile?.mapSecNamesOffset >= 0) candidates.push(profile.mapSecNamesOffset);
    for (const off of KNOWN_MAPSEC_NAME_OFFSETS.profileB) {
      if (!candidates.includes(off)) candidates.push(off);
    }

    let tableOff = -1;
    let tableLen = 0;

    for (const off of candidates) {
      const len = validateProfileBSectionNamesAt(rom, off, 8);
      if (len >= 8) {
        tableOff = off;
        tableLen = Math.min(len, 109);
        break;
      }
    }

    // Heuristic scan for repointed / patched Profile B ROMs (e.g. SLNET or translations)
    if (tableOff < 0) {
      const limit = rom.length - 44 * 4;
      let bestOff = -1;
      let bestLen = 0;
      for (let off = 0x100; off <= limit; off += 4) {
        const ptr0 = readU32(rom, off);
        if (ptr0 < 0x08000000 || ptr0 >= 0x0a000000) continue;
        const ptr1 = readU32(rom, off + 4);
        if (ptr1 < 0x08000000 || ptr1 >= 0x0a000000) continue;
        const len = validateProfileBSectionNamesAt(rom, off, 40);
        if (len > bestLen) {
          bestLen = len;
          bestOff = off;
          if (len >= 100) break;
          off += len * 4;
        }
      }
      if (bestOff >= 0) {
        tableOff = bestOff;
        tableLen = Math.min(bestLen, 109);
      }
    }

    if (tableOff >= 0) {
      let count = 0;
      for (let i = 0; i < tableLen; i++) {
        const target = ptrToOffset(readU32(rom, tableOff + i * 4), rom.length);
        const label = target >= 0 ? readCleanGbaLabel(rom, target, 28) : null;
        if (label) {
          routeNamesById[0x58 + i] = formatRomLabelCase(label);
          count++;
        }
      }
      return { offset: tableOff, routeNamesById, count };
    }
    return { offset: -1, routeNamesById, count: 0 };
  }

  // Profile A: gRegionMapEntries (8-byte structs, base mapSecId = 0)
  const candidates = [];
  if (profile?.regionMapEntriesOffset >= 0) candidates.push(profile.regionMapEntriesOffset);
  for (const off of KNOWN_MAPSEC_NAME_OFFSETS.profileA) {
    if (!candidates.includes(off)) candidates.push(off);
  }

  let tableOff = -1;
  let tableLen = 0;

  for (const off of candidates) {
    const len = validateProfileASectionEntriesAt(rom, off, 8);
    if (len >= 8) {
      tableOff = off;
      tableLen = Math.min(len, 213);
      break;
    }
  }

  if (tableOff < 0) {
    const limit = rom.length - 50 * 8;
    let bestOff = -1;
    let bestLen = 0;
    for (let off = 0x100; off <= limit; off += 4) {
      const ptr0 = readU32(rom, off + 4);
      if (ptr0 < 0x08000000 || ptr0 >= 0x0a000000) continue;
      const len = validateProfileASectionEntriesAt(rom, off, 50);
      if (len > bestLen) {
        bestLen = len;
        bestOff = off;
        if (len >= 120) break;
        off += len * 8;
      }
    }
    if (bestOff >= 0) {
      tableOff = bestOff;
      tableLen = Math.min(bestLen, 213);
    }
  }

  if (tableOff >= 0) {
    let count = 0;
    for (let i = 0; i < tableLen; i++) {
      const target = ptrToOffset(readU32(rom, tableOff + i * 8 + 4), rom.length);
      const label = target >= 0 ? readCleanGbaLabel(rom, target, 28) : null;
      if (label) {
        routeNamesById[i] = formatRomLabelCase(label);
        count++;
      }
    }
    return { offset: tableOff, routeNamesById, count };
  }

  return { offset: -1, routeNamesById, count: 0 };
}

// ---------------------------------------------------------------------------
// 3. Map Groups, Map Headers & Event Bytecode Extraction (Radar Data)
// ---------------------------------------------------------------------------

function isValidMapHeaderAt(rom, headerOff) {
  if (headerOff < 0 || headerOff + 28 > rom.length) return false;
  const layoutPtr = readU32(rom, headerOff + 0x00);
  if (ptrToOffset(layoutPtr, rom.length) < 0) return false;

  const eventsPtr = readU32(rom, headerOff + 0x04);
  if (eventsPtr !== 0 && ptrToOffset(eventsPtr, rom.length) < 0) return false;

  const scriptsPtr = readU32(rom, headerOff + 0x08);
  if (scriptsPtr !== 0 && ptrToOffset(scriptsPtr, rom.length) < 0) return false;

  const connectionsPtr = readU32(rom, headerOff + 0x0c);
  if (connectionsPtr !== 0 && ptrToOffset(connectionsPtr, rom.length) < 0) return false;

  const mapSec = rom[headerOff + 0x14];
  if (mapSec > 230) return false;

  if (eventsPtr !== 0) {
    const evOff = ptrToOffset(eventsPtr, rom.length);
    if (evOff + 20 > rom.length) return false;
    const objCount = rom[evOff];
    const warpCount = rom[evOff + 1];
    const coordCount = rom[evOff + 2];
    const bgCount = rom[evOff + 3];
    if (objCount > 64 || warpCount > 64 || coordCount > 64 || bgCount > 64) return false;
    if (objCount > 0 && ptrToOffset(readU32(rom, evOff + 0x04), rom.length) < 0) return false;
    if (bgCount > 0 && ptrToOffset(readU32(rom, evOff + 0x10), rom.length) < 0) return false;
  }

  return true;
}

function validateMapGroupsAt(rom, offset, groupSizes, minGroups = 6) {
  if (offset < 0 || offset + groupSizes.length * 4 > rom.length) return false;
  let validGroups = 0;
  let validHeaders = 0;

  for (let g = 0; g < groupSizes.length; g++) {
    const groupOff = ptrToOffset(readU32(rom, offset + g * 4), rom.length);
    if (groupOff < 0) return false;
    const map0Ptr = groupOff + 4 <= rom.length ? readU32(rom, groupOff) : 0;
    const map0Off = ptrToOffset(map0Ptr, rom.length);
    if (map0Off >= 0 && isValidMapHeaderAt(rom, map0Off)) {
      validGroups++;
      validHeaders++;
    }
  }
  return validGroups >= minGroups && validHeaders >= minGroups;
}

export function findMapGroupsOffset(rom, profile, gameVersion = 'emerald') {
  const profileB = isProfileBVersion(gameVersion);
  const groupSizes = profileB ? PROFILE_B_GROUP_SIZES : PROFILE_A_GROUP_SIZES;
  if (!rom || rom.length < groupSizes.length * 4 + 64) return -1;

  const candidates = [];
  if (profile?.mapGroupsOffset >= 0) candidates.push(profile.mapGroupsOffset);
  const known = profileB ? KNOWN_MAP_GROUPS_OFFSETS.profileB : KNOWN_MAP_GROUPS_OFFSETS.profileA;
  for (const off of known) {
    if (!candidates.includes(off)) candidates.push(off);
  }

  for (const off of candidates) {
    if (validateMapGroupsAt(rom, off, groupSizes, 2)) return off;
  }

  // Structural heuristic for SLNET / repointed ROMs: scan for `groupSizes.length`
  // consecutive 0x08xxxxxx pointers whose entries resolve to valid MapHeaders.
  const limit = rom.length - groupSizes.length * 4;
  for (let off = 0x100; off <= limit; off += 4) {
    const p0 = readU32(rom, off);
    if (p0 < 0x08000000 || p0 >= 0x0a000000) continue;
    const p1 = readU32(rom, off + 4);
    if (p1 < 0x08000000 || p1 >= 0x0a000000) continue;
    const pLast = readU32(rom, off + (groupSizes.length - 1) * 4);
    if (pLast < 0x08000000 || pLast >= 0x0a000000) continue;
    if (validateMapGroupsAt(rom, off, groupSizes, Math.min(12, groupSizes.length))) {
      return off;
    }
  }

  return -1;
}

/**
 * Inspects an object event script for:
 *  - Ground item ball (`copyvarifnotzero 0x8000, item; copyvarifnotzero 0x8001, qty; callstd 1`)
 *  - Shop inventory (`pokemart <ptr>` opcode 0x86)
 *  - NPC gift item (`copyvarifnotzero/setvar 0x8000, item; ... callstd 0`)
 */
function inspectObjectScript(rom, scriptOff, itemsById, defaultFlag) {
  const result = {
    ground: null,
    shopItems: null,
    gift: null
  };
  if (scriptOff < 0 || scriptOff + 8 > rom.length) return result;

  // 1) Fast exact check for Ground Item Ball (10..12 bytes)
  // Pattern: 1A 00 80 <u16 item> 1A 01 80 <u16 qty> 09 01
  if (
    scriptOff + 12 <= rom.length &&
    rom[scriptOff] === 0x1a &&
    rom[scriptOff + 1] === 0x00 &&
    rom[scriptOff + 2] === 0x80 &&
    rom[scriptOff + 5] === 0x1a &&
    rom[scriptOff + 6] === 0x01 &&
    rom[scriptOff + 7] === 0x80 &&
    rom[scriptOff + 10] === 0x09 &&
    rom[scriptOff + 11] === 0x01
  ) {
    const itemId = readU16(rom, scriptOff + 3);
    const qty = readU16(rom, scriptOff + 8) || 1;
    if (itemsById[itemId]) {
      result.ground = { itemId, qty };
      return result;
    }
  }

  // Also check reversed var order (0x8001 then 0x8000) or 0x16 setvar variant
  if (
    scriptOff + 12 <= rom.length &&
    (rom[scriptOff] === 0x1a || rom[scriptOff] === 0x16) &&
    (rom[scriptOff + 5] === 0x1a || rom[scriptOff + 5] === 0x16) &&
    rom[scriptOff + 10] === 0x09 &&
    rom[scriptOff + 11] === 0x01
  ) {
    const varA = readU16(rom, scriptOff + 1);
    const valA = readU16(rom, scriptOff + 3);
    const varB = readU16(rom, scriptOff + 6);
    const valB = readU16(rom, scriptOff + 8);
    const itemId = varA === 0x8000 ? valA : varB === 0x8000 ? valB : 0;
    const qty = (varA === 0x8001 ? valA : varB === 0x8001 ? valB : 1) || 1;
    if (itemId && itemsById[itemId]) {
      result.ground = { itemId, qty };
      return result;
    }
  }

  // 2) Bounded bytecode scan of the first 96 bytes for shop (`0x86 <ptr>`) or NPC gift (`0x09 0x00`)
  const scanLimit = Math.min(rom.length, scriptOff + 96);
  let pendingItemId = 0;
  let pendingQty = 1;
  let scriptFlag = defaultFlag || null;

  for (let i = scriptOff; i < scanLimit; i++) {
    const op = rom[i];

    // Stop early at script end (`0x02`) if we already found something
    if (op === 0x02 && (result.shopItems || result.gift)) break;

    // `checkflag <u16>` (0x2B) or `setflag <u16>` (0x29)
    if ((op === 0x2b || op === 0x29) && i + 2 < scanLimit) {
      const fl = readU16(rom, i + 1);
      if (fl > 0 && fl < 0x1000 && !scriptFlag) {
        scriptFlag = fl;
      }
    }

    // `pokemart <u32 ptr>` (0x86)
    if (op === 0x86 && !result.shopItems && i + 4 < rom.length) {
      const listOff = ptrToOffset(readU32(rom, i + 1), rom.length);
      if (listOff >= 0 && listOff + 4 <= rom.length) {
        const shopList = [];
        let validList = true;
        for (let k = 0; k < 40; k++) {
          const itemOff = listOff + k * 2;
          if (itemOff + 2 > rom.length) {
            validList = false;
            break;
          }
          const id = readU16(rom, itemOff);
          if (id === 0) break;
          const entry = itemsById[id];
          if (!entry) {
            validList = false;
            break;
          }
          shopList.push({
            item: entry.name,
            itemId: id,
            price: entry.price
          });
        }
        if (validList && shopList.length > 0) {
          result.shopItems = shopList;
        }
      }
    }

    // `copyvarifnotzero` (0x1A) or `setvar` (0x16) setting 0x8000 (item) or 0x8001 (qty)
    if ((op === 0x1a || op === 0x16) && i + 4 < scanLimit) {
      const v = readU16(rom, i + 1);
      const val = readU16(rom, i + 3);
      if (v === 0x8000 && itemsById[val]) {
        pendingItemId = val;
      } else if (v === 0x8001 && val >= 1 && val <= 99) {
        pendingQty = val;
      }
    }

    // `callstd 0` (STD_OBTAIN_ITEM)
    if (op === 0x09 && i + 1 < scanLimit && rom[i + 1] === 0x00 && pendingItemId && !result.gift) {
      result.gift = {
        itemId: pendingItemId,
        qty: pendingQty,
        flag: scriptFlag
      };
    }
  }

  return result;
}

/**
 * Extracts full route/area names and Radar world data directly from the ROM.
 */
export function extractGen3WorldRadarFromRom(rom, profile, gameVersion = 'emerald') {
  const empty = {
    extractedFromRom: false,
    routeNamesById: {},
    itemsById: {},
    radarPack: {
      name: 'ROM Local',
      maps: {},
      sections: {}
    },
    stats: {
      routes: 0,
      items: 0,
      maps: 0,
      ground: 0,
      hidden: 0,
      npcs: 0,
      shops: 0
    }
  };

  if (!rom || rom.length < 0x100) return empty;

  const { items: itemsById, count: itemCount } = extractGen3ItemsFromRom(rom, profile, gameVersion);
  const { routeNamesById, count: routeCount } = extractGen3RouteNamesFromRom(rom, profile, gameVersion);
  const mapGroupsOff = findMapGroupsOffset(rom, profile, gameVersion);

  const maps = {};
  const sections = {};
  const stats = {
    routes: routeCount,
    items: itemCount,
    maps: 0,
    ground: 0,
    hidden: 0,
    npcs: 0,
    shops: 0
  };

  if (mapGroupsOff < 0) {
    return {
      extractedFromRom: routeCount > 0 || itemCount > 0,
      routeNamesById,
      itemsById,
      radarPack: { name: 'ROM Local', maps, sections },
      stats
    };
  }

  const profileB = isProfileBVersion(gameVersion);
  const groupSizes = profileB ? PROFILE_B_GROUP_SIZES : PROFILE_A_GROUP_SIZES;
  const hiddenFlagBase = profileB ? 0x3e8 : 0x1f4;

  const ensureSection = (secKey, secName) => {
    if (!sections[secKey]) {
      sections[secKey] = {
        name: secName,
        ground: [],
        hidden: [],
        npcs: [],
        trades: [],
        tutors: [],
        services: [],
        statics: [],
        shops: []
      };
    }
    return sections[secKey];
  };

  const groupOffsets = [];
  for (let g = 0; g < groupSizes.length; g++) {
    groupOffsets.push(ptrToOffset(readU32(rom, mapGroupsOff + g * 4), rom.length));
  }
  const sortedValidOffsets = [...new Set(groupOffsets.filter((o) => o >= 0))].sort((a, b) => a - b);
  const visitedHeaders = new Set();

  for (let g = 0; g < groupSizes.length; g++) {
    const groupOff = groupOffsets[g];
    if (groupOff < 0) continue;
    const nextIdx = sortedValidOffsets.indexOf(groupOff) + 1;
    const nextGroupOff = nextIdx > 0 && nextIdx < sortedValidOffsets.length
      ? sortedValidOffsets[nextIdx]
      : rom.length;
    const maxSafeCount = Math.floor((nextGroupOff - groupOff) / 4);
    const mapCount = Math.min(groupSizes[g], Math.max(1, maxSafeCount));

    for (let n = 0; n < mapCount; n++) {
      const entryPtrOff = groupOff + n * 4;
      if (entryPtrOff + 4 > rom.length) break;
      const headerOff = ptrToOffset(readU32(rom, entryPtrOff), rom.length);
      if (headerOff < 0 || !isValidMapHeaderAt(rom, headerOff)) continue;

      const mapSecId = rom[headerOff + 0x14];
      const secKey = `SEC_${mapSecId}`;
      const secName = routeNamesById[mapSecId] || `Área #${mapSecId}`;
      const mapKey = `${g}:${n}`;

      maps[mapKey] = {
        name: secName,
        section: secKey,
        sectionName: secName,
        mapSecId
      };
      stats.maps++;

      if (visitedHeaders.has(headerOff)) continue;
      visitedHeaders.add(headerOff);

      const sec = ensureSection(secKey, secName);
      const eventsPtr = readU32(rom, headerOff + 0x04);
      if (!eventsPtr) continue;
      const eventsOff = ptrToOffset(eventsPtr, rom.length);
      if (eventsOff < 0 || eventsOff + 20 > rom.length) continue;

      // Parse ObjectEventTemplates (24 bytes each)
      const objCount = Math.min(rom[eventsOff], 64);
      const objBase = objCount > 0 ? ptrToOffset(readU32(rom, eventsOff + 0x04), rom.length) : -1;
      if (objBase >= 0 && itemCount > 0) {
        const seenShopKeys = new Set();
        for (let oi = 0; oi < objCount; oi++) {
          const oOff = objBase + oi * 24;
          if (oOff + 24 > rom.length) break;
          const x = readS16(rom, oOff + 0x04);
          const y = readS16(rom, oOff + 0x06);
          const scriptOff = ptrToOffset(readU32(rom, oOff + 0x10), rom.length);
          const flagId = readU16(rom, oOff + 0x14);
          if (scriptOff < 0) continue;

          const parsed = inspectObjectScript(rom, scriptOff, itemsById, flagId);
          if (parsed.ground) {
            const it = itemsById[parsed.ground.itemId];
            sec.ground.push({
              item: it.name,
              itemId: it.id,
              qty: parsed.ground.qty,
              x,
              y,
              flag: flagId || null,
              mapKey
            });
            stats.ground++;
          } else if (parsed.shopItems) {
            const shopSig = `${mapKey}:${parsed.shopItems.map((s) => s.itemId).join(',')}`;
            if (!seenShopKeys.has(shopSig)) {
              seenShopKeys.add(shopSig);
              sec.shops.push({
                label: secName,
                x,
                y,
                mapKey,
                currency: 'money',
                items: parsed.shopItems
              });
              stats.shops++;
            }
          } else if (parsed.gift) {
            const it = itemsById[parsed.gift.itemId];
            sec.npcs.push({
              npc: 'NPC',
              item: it.name,
              itemId: it.id,
              qty: parsed.gift.qty,
              x,
              y,
              flag: parsed.gift.flag || null,
              mapKey
            });
            stats.npcs++;
          }
        }
      }

      // Parse BgEvents (12 bytes each) — Hidden Items (kind === 7)
      const bgCount = Math.min(rom[eventsOff + 0x03], 64);
      const bgBase = bgCount > 0 ? ptrToOffset(readU32(rom, eventsOff + 0x10), rom.length) : -1;
      if (bgBase >= 0 && itemCount > 0) {
        for (let bi = 0; bi < bgCount; bi++) {
          const bOff = bgBase + bi * 12;
          if (bOff + 12 > rom.length) break;
          const kind = rom[bOff + 0x05];
          if (kind !== 7) continue;
          const x = readU16(rom, bOff + 0x00);
          const y = readU16(rom, bOff + 0x02);
          const data = readU32(rom, bOff + 0x08);
          const itemId = data & 0xffff;
          const it = itemsById[itemId];
          if (!it) continue;

          const flagOffset = (data >>> 16) & 0xff;
          const flag = hiddenFlagBase + flagOffset;
          const qty = profileB ? (((data >>> 24) & 0x7f) || 1) : 1;
          const underfoot = profileB ? Boolean((data >>> 31) & 1) : false;

          sec.hidden.push({
            item: it.name,
            itemId: it.id,
            qty,
            x,
            y,
            flag,
            underfoot,
            mapKey
          });
          stats.hidden++;
        }
      }
    }
  }

  return {
    extractedFromRom: stats.maps > 0 || stats.routes > 0 || stats.items > 0,
    routeNamesById,
    itemsById,
    radarPack: {
      name: 'ROM Local',
      maps,
      sections
    },
    stats
  };
}
