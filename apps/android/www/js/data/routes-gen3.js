/**
 * Tabela neutra de áreas (IDs de localização 32-bit), conversão numérica interna -> nacional
 * e codificação/decodificação de strings de 8 bits.
 * Nenhum nome protegido de personagem ou região comercial é distribuído com o aplicativo;
 * rótulos personalizados podem ser carregados via ROM local ou pacotes JSON do usuário.
 */

const PROFILE_A_ROUTE_IDS = [
  0, 16, 1, 18, 17, 7, 19, 59, 10, 31, 60, 2, 55, 20, 21, 22, 23, 61, 24, 8,
  25, 62, 9, 32, 5, 26, 82, 27, 74, 56, 76, 3, 28, 4, 29, 63, 30, 33, 34, 11,
  35, 80, 36, 57, 37, 65, 38, 12, 66, 39, 50, 13, 40, 67, 41, 51, 14, 72, 42,
  43, 68, 44, 45, 71, 46, 85, 6, 47, 48, 49, 78, 15, 70, 58
];

const PROFILE_B_ROUTE_IDS = [
  88, 101, 89, 122, 102, 131, 103, 132, 104, 91, 124, 125, 105, 106, 94, 111,
  134, 109, 110, 136, 108, 107, 93, 141, 112, 113, 114, 115, 116, 117, 118, 96,
  135, 142, 119, 120, 97, 143, 121, 140, 123, 133
];

function buildNeutralRoutes(ids) {
  return ids.map((id, idx) => ({
    id,
    name: `Área ${String(idx + 1).padStart(2, '0')} (#${id})`,
    category: 'Área',
    encounters: []
  }));
}

export const HOENN_ROUTES = buildNeutralRoutes(PROFILE_A_ROUTE_IDS);
export const KANTO_ROUTES = buildNeutralRoutes(PROFILE_B_ROUTE_IDS);

// Tabela de nomes preenchida apenas em tempo de execução (via ROM ou pacote JSON local do usuário).
export const SPECIES_NAMES = {};

// Mapeamento numérico puro de índices internos (277..411) para índices canônicos (252..386).
const INTERNAL_277_TO_NATIONAL = [
  252, 253, 254, 255, 256, 257, 258, 259, 260, 261, 262, 263, 264, 265, 266, 267, 268, 269, 270, 271,
  272, 273, 274, 275, 290, 291, 292, 276, 277, 285, 286, 327, 278, 279, 283, 284, 320, 321, 300, 301,
  352, 343, 344, 299, 324, 302, 339, 340, 370, 341, 342, 349, 350, 318, 319, 328, 329, 330, 296, 297,
  309, 310, 322, 323, 363, 364, 365, 331, 332, 361, 362, 337, 338, 298, 325, 326, 311, 312, 303, 307,
  308, 333, 334, 360, 355, 356, 315, 287, 288, 289, 316, 317, 357, 293, 294, 295, 366, 367, 368, 359,
  353, 354, 336, 335, 369, 304, 305, 306, 351, 313, 314, 345, 346, 347, 348, 280, 281, 282, 371, 372,
  373, 374, 375, 376, 377, 378, 379, 382, 383, 384, 380, 381, 385, 386, 358
];

export const GEN3_INTERNAL_TO_NATIONAL = {};
for (let id = 1; id <= 251; id++) {
  GEN3_INTERNAL_TO_NATIONAL[id] = id;
}
for (let i = 0; i < INTERNAL_277_TO_NATIONAL.length; i++) {
  GEN3_INTERNAL_TO_NATIONAL[277 + i] = INTERNAL_277_TO_NATIONAL[i];
}

let customPackInfo = null;
const customRouteNames = new Map();

export function registerGen3CustomPack(pack = {}) {
  if (!pack || typeof pack !== 'object') {
    throw new Error('Pacote de dados inválido.');
  }
  let speciesCount = 0;
  let routeCount = 0;

  if (pack.species && typeof pack.species === 'object') {
    for (const [idStr, name] of Object.entries(pack.species)) {
      const id = Number(idStr);
      if (Number.isFinite(id) && id > 0 && typeof name === 'string' && name.trim()) {
        SPECIES_NAMES[id] = name.trim().slice(0, 32);
        speciesCount += 1;
      }
    }
  }

  if (pack.routes && typeof pack.routes === 'object') {
    for (const [idStr, entry] of Object.entries(pack.routes)) {
      const id = Number(idStr);
      if (!Number.isFinite(id)) continue;
      const label = typeof entry === 'string' ? entry.trim() : String(entry?.name || '').trim();
      if (label) {
        customRouteNames.set(id, label.slice(0, 48));
        routeCount += 1;
      }
    }
    for (const list of [HOENN_ROUTES, KANTO_ROUTES]) {
      for (const route of list) {
        if (customRouteNames.has(route.id)) {
          route.name = customRouteNames.get(route.id);
        }
      }
    }
  }

  customPackInfo = {
    name: String(pack.name || 'Pacote Local'),
    speciesCount,
    routeCount
  };
  return customPackInfo;
}

export function clearGen3CustomPack() {
  for (const key of Object.keys(SPECIES_NAMES)) {
    delete SPECIES_NAMES[key];
  }
  customRouteNames.clear();
  HOENN_ROUTES.forEach((route, idx) => {
    route.name = `Área ${String(idx + 1).padStart(2, '0')} (#${route.id})`;
  });
  KANTO_ROUTES.forEach((route, idx) => {
    route.name = `Área ${String(idx + 1).padStart(2, '0')} (#${route.id})`;
  });
  customPackInfo = null;
}

export function getGen3CustomPackInfo() {
  return customPackInfo;
}

export function internalToNationalSpeciesId(internalId) {
  return GEN3_INTERNAL_TO_NATIONAL[internalId] || 0;
}

export function getRoutesForGame(gameVersion) {
  return gameVersion === 'firered' || gameVersion === 'firered_slnet' ? KANTO_ROUTES : HOENN_ROUTES;
}

export function getSpeciesName(speciesId) {
  const id = Number(speciesId) || 0;
  return SPECIES_NAMES[id] || `Entidade #${id}`;
}

const PROFILE_A_OVERWORLD_MAP_TO_ROUTE = {
  0: 7, 1: 8, 2: 9, 3: 10, 4: 11, 5: 12, 6: 13, 7: 14, 8: 15,
  9: 0, 10: 1, 11: 2, 12: 3, 13: 4, 14: 5, 15: 6
};

const PROFILE_A_INDOOR_GROUP_TO_ROUTE = {
  1: 0, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 7: 6,
  8: 7, 9: 8, 10: 9, 11: 10, 12: 11, 13: 12, 14: 13, 15: 14, 16: 15
};

const PROFILE_B_OVERWORLD_MAP_TO_ROUTE = {
  0: 88, 1: 89, 2: 90, 3: 91, 4: 92, 5: 94, 6: 93, 7: 96, 8: 97, 9: 98, 10: 95
};

const PROFILE_B_INDOOR_GROUP_TO_ROUTE = {
  4: 88, 5: 89, 6: 90, 7: 91, 8: 92, 9: 94, 10: 93, 11: 96, 12: 97, 13: 98, 14: 95,
  15: 102, 16: 104, 17: 105, 18: 106, 19: 107, 20: 108, 21: 110, 22: 111, 23: 112,
  24: 115, 25: 116, 26: 118, 27: 119, 28: 122, 29: 123, 30: 125
};

/**
 * Converte (mapGroup, mapNum) de SaveBlock1 para o ID numérico de área.
 */
export function mapCoordsToRouteId(gameVersion, mapGroup, mapNum) {
  if (gameVersion === 'firered' || gameVersion === 'firered_slnet') {
    if (mapGroup === 3) {
      if (PROFILE_B_OVERWORLD_MAP_TO_ROUTE[mapNum] !== undefined) {
        return PROFILE_B_OVERWORLD_MAP_TO_ROUTE[mapNum];
      }
      if (mapNum >= 19 && mapNum <= 43) {
        return 101 + (mapNum - 19);
      }
    }
    if (PROFILE_B_INDOOR_GROUP_TO_ROUTE[mapGroup] !== undefined) {
      return PROFILE_B_INDOOR_GROUP_TO_ROUTE[mapGroup];
    }
    if (mapGroup === 1) {
      if (mapNum === 0) return 131;
      if (mapNum >= 1 && mapNum <= 3) return 132;
      if (mapNum >= 14 && mapNum <= 16) return 134;
      if (mapNum >= 17 && mapNum <= 18) return 136;
      if (mapNum >= 19 && mapNum <= 25) return 141;
      if (mapNum >= 26 && mapNum <= 30) return 142;
      if (mapNum >= 31 && mapNum <= 34) return 143;
      if (mapNum === 35) return 140;
      if (mapNum >= 36 && mapNum <= 38) return 133;
    }
    return null;
  }

  if (mapGroup === 0) {
    if (PROFILE_A_OVERWORLD_MAP_TO_ROUTE[mapNum] !== undefined) {
      return PROFILE_A_OVERWORLD_MAP_TO_ROUTE[mapNum];
    }
    if (mapNum >= 16 && mapNum <= 51) {
      return mapNum;
    }
    return null;
  }
  if (PROFILE_A_INDOOR_GROUP_TO_ROUTE[mapGroup] !== undefined) {
    return PROFILE_A_INDOOR_GROUP_TO_ROUTE[mapGroup];
  }
  if (mapGroup === 24) {
    if (mapNum <= 3) return 63;
    if (mapNum === 4) return 60;
    if (mapNum >= 7 && mapNum <= 10) return 55;
    if (mapNum === 11) return 59;
    if (mapNum === 12) return 56;
    if (mapNum === 13) return 76;
    if (mapNum === 14) return 74;
    if (mapNum >= 15 && mapNum <= 22) return 65;
    if (mapNum >= 23 && mapNum <= 29) return 66;
    if (mapNum >= 30 && mapNum <= 39) return 68;
    if (mapNum >= 40 && mapNum <= 42) return 72;
    if (mapNum >= 43 && mapNum <= 45) return 70;
    if (mapNum >= 46 && mapNum <= 51) return 67;
    if (mapNum >= 52 && mapNum <= 53) return 62;
    if (mapNum >= 54 && mapNum <= 66) return 61;
    if (mapNum === 69) return 80;
    if (mapNum === 71) return 82;
    if (mapNum >= 76 && mapNum <= 77) return 78;
    if (mapNum >= 81 && mapNum <= 86) return 85;
  }
  if (mapGroup === 26) {
    if (mapNum <= 5) return 57;
    return 58;
  }
  return null;
}

const GBA_CHAR_MAP = {
  0x00: ' ',
  0x1B: 'é',
  0xA1: '0', 0xA2: '1', 0xA3: '2', 0xA4: '3', 0xA5: '4',
  0xA6: '5', 0xA7: '6', 0xA8: '7', 0xA9: '8', 0xAA: '9',
  0xAB: '!', 0xAC: '?', 0xAD: '.', 0xAE: '-',
  0xB4: "'", 0xB5: '♂', 0xB6: '♀',
  0xB8: ',', 0xBA: '/',
  0xF0: ':',
  0xBB: 'A', 0xBC: 'B', 0xBD: 'C', 0xBE: 'D', 0xBF: 'E',
  0xC0: 'F', 0xC1: 'G', 0xC2: 'H', 0xC3: 'I', 0xC4: 'J',
  0xC5: 'K', 0xC6: 'L', 0xC7: 'M', 0xC8: 'N', 0xC9: 'O',
  0xCA: 'P', 0xCB: 'Q', 0xCC: 'R', 0xCD: 'S', 0xCE: 'T',
  0xCF: 'U', 0xD0: 'V', 0xD1: 'W', 0xD2: 'X', 0xD3: 'Y',
  0xD4: 'Z',
  0xD5: 'a', 0xD6: 'b', 0xD7: 'c', 0xD8: 'd', 0xD9: 'e',
  0xDA: 'f', 0xDB: 'g', 0xDC: 'h', 0xDD: 'i', 0xDE: 'j',
  0xDF: 'k', 0xE0: 'l', 0xE1: 'm', 0xE2: 'n', 0xE3: 'o',
  0xE4: 'p', 0xE5: 'q', 0xE6: 'r', 0xE7: 's', 0xE8: 't',
  0xE9: 'u', 0xEA: 'v', 0xEB: 'w', 0xEC: 'x', 0xED: 'y',
  0xEE: 'z'
};

const REVERSE_GBA_CHAR_MAP = Object.fromEntries(
  Object.entries(GBA_CHAR_MAP).map(([hex, ch]) => [ch, Number(hex)])
);

export function decodeGbaString(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0xFF) break;
    out += GBA_CHAR_MAP[b] ?? '?';
  }
  return out.trim();
}

export function encodeGbaString(str, maxLength = 10) {
  const buf = new Uint8Array(maxLength);
  buf.fill(0xFF);
  const clean = String(str || '').slice(0, maxLength);
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    buf[i] = REVERSE_GBA_CHAR_MAP[ch] ?? 0xAE;
  }
  return buf;
}
