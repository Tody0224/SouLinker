/**
 * Clean-room Radar Data Pack loader (no static retail map/item catalogs bundled).
 * Users may optionally import a local JSON data pack for map/resource annotations,
 * while live (X, Y) coordinates and partner position work out of the box.
 */

export const RADAR_MAP_META = {};
export const RADAR_SECTION_ITEMS = {};

let customPackInfo = null;

function normalizeSectionEntry(sec = {}, fallbackName = '') {
  return {
    name: String(sec.name || fallbackName || ''),
    ground: Array.isArray(sec.ground) ? sec.ground : [],
    hidden: Array.isArray(sec.hidden) ? sec.hidden : [],
    npcs: Array.isArray(sec.npcs) ? sec.npcs : [],
    trades: Array.isArray(sec.trades) ? sec.trades : [],
    tutors: Array.isArray(sec.tutors) ? sec.tutors : [],
    services: Array.isArray(sec.services) ? sec.services : [],
    statics: Array.isArray(sec.statics) ? sec.statics : [],
    shops: Array.isArray(sec.shops) ? sec.shops : [],
  };
}

/**
 * Imports a user-supplied JSON radar data pack:
 * { name?: string, maps?: { "g:n": { name, section, sectionName } }, sections?: { "SEC": { ground, hidden, ... } } }
 */
export function importRadarDataPack(pack) {
  if (!pack || typeof pack !== 'object') {
    throw new Error('Pacote de radar inválido.');
  }
  clearRadarDataPack();

  const maps = pack.maps || pack.locations || {};
  const sections = pack.sections || {};
  let mapCount = 0;

  for (const [key, meta] of Object.entries(maps)) {
    if (!meta || typeof meta !== 'object') continue;
    const sectionKey = String(meta.section || key);
    RADAR_MAP_META[key] = {
      name: String(meta.name || `Mapa ${key}`),
      section: sectionKey,
      sectionName: String(meta.sectionName || meta.name || `Área ${key}`),
    };
    if (meta.items && typeof meta.items === 'object' && !sections[sectionKey]) {
      RADAR_SECTION_ITEMS[sectionKey] = normalizeSectionEntry(meta.items, RADAR_MAP_META[key].sectionName);
    }
    mapCount += 1;
  }

  for (const [secKey, secData] of Object.entries(sections)) {
    if (!secData || typeof secData !== 'object') continue;
    RADAR_SECTION_ITEMS[secKey] = normalizeSectionEntry(secData, secKey);
  }

  customPackInfo = {
    name: String(pack.name || 'Pacote Local'),
    mapCount,
    sectionCount: Object.keys(RADAR_SECTION_ITEMS).length,
  };
  return customPackInfo;
}

export function clearRadarDataPack() {
  for (const key of Object.keys(RADAR_MAP_META)) delete RADAR_MAP_META[key];
  for (const key of Object.keys(RADAR_SECTION_ITEMS)) delete RADAR_SECTION_ITEMS[key];
  customPackInfo = null;
}

export function hasRadarDataPack() {
  return Boolean(customPackInfo && Object.keys(RADAR_MAP_META).length > 0);
}

export function getRadarDataPackInfo() {
  return customPackInfo;
}

/**
 * Resolves the current map and its grouped resources if a user data pack is loaded,
 * or returns a neutral coordinate descriptor (`Mapa g:n`) when no pack is loaded.
 */
export function getLocationItems(mapGroup, mapNum) {
  if (mapGroup == null || mapNum == null) return null;
  const g = Number(mapGroup);
  const n = Number(mapNum);
  if (!Number.isFinite(g) || !Number.isFinite(n)) return null;
  const key = `${g}:${n}`;
  const meta = RADAR_MAP_META[key];
  if (!meta) {
    return {
      mapKey: key,
      mapName: `Mapa ${key}`,
      section: `AREA_${g}_${n}`,
      sectionName: `Mapa ${key}`,
      ground: [],
      hidden: [],
      npcs: [],
      trades: [],
      tutors: [],
      services: [],
      statics: [],
      shops: [],
    };
  }
  const sec = RADAR_SECTION_ITEMS[meta.section] || normalizeSectionEntry({}, meta.sectionName);
  return {
    mapKey: key,
    mapName: meta.name,
    section: meta.section,
    sectionName: meta.sectionName,
    ground: sec.ground || [],
    hidden: sec.hidden || [],
    npcs: sec.npcs || [],
    trades: sec.trades || [],
    tutors: sec.tutors || [],
    services: sec.services || [],
    statics: sec.statics || [],
    shops: sec.shops || [],
  };
}

/**
 * Computes live compass arrow and step distance from player (px, py) to target (ix, iy) on the same map.
 */
export function formatRelativeItemPosition(px, py, ix, iy) {
  const dx = Number(ix) - Number(px);
  const dy = Number(iy) - Number(py);
  const manhattan = Math.abs(dx) + Math.abs(dy);
  if (manhattan === 0) {
    return { arrow: '★', label: 'No seu tile!', dx, dy, dist: 0 };
  }
  if (manhattan === 1) {
    const dir = dy < 0 ? 'acima' : dy > 0 ? 'abaixo' : dx > 0 ? 'à direita' : 'à esquerda';
    const arrow = dy < 0 ? '↑' : dy > 0 ? '↓' : dx > 0 ? '→' : '←';
    return { arrow, label: `1 passo ${dir}!`, dx, dy, dist: 1 };
  }
  let arrow = '•';
  if (dx > 0 && dy < 0) arrow = '↗';
  else if (dx > 0 && dy > 0) arrow = '↘';
  else if (dx < 0 && dy < 0) arrow = '↖';
  else if (dx < 0 && dy > 0) arrow = '↙';
  else if (dx > 0) arrow = '→';
  else if (dx < 0) arrow = '←';
  else if (dy < 0) arrow = '↑';
  else if (dy > 0) arrow = '↓';
  const parts = [];
  if (dx !== 0) parts.push(`${Math.abs(dx)} ${dx > 0 ? 'dir' : 'esq'}`);
  if (dy !== 0) parts.push(`${Math.abs(dy)} ${dy > 0 ? 'baixo' : 'cima'}`);
  return { arrow, label: parts.join(', '), dx, dy, dist: manhattan };
}
