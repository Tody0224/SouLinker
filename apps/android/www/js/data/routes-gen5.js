/**
 * Tabela neutra de áreas para portátil Tela Dupla (clean-room, 100% offline).
 * Nenhum nome protegido é distribuído; rótulos podem ser carregados via pacote JSON do usuário.
 */

export const NDS_GAME_VERSIONS = new Set(['bw', 'b2w2']);

export function isNdsGameVersion(version) {
  return NDS_GAME_VERSIONS.has(String(version || '').toLowerCase());
}

export const GEN5_SPECIES_NAMES = {};

export function getGen5SpeciesName(id) {
  const num = Number(id) || 0;
  return GEN5_SPECIES_NAMES[num] || `Entidade #${num}`;
}

function buildNeutralDualRoutes(startId, count) {
  const list = [];
  for (let i = 0; i < count; i++) {
    const id = startId + i;
    list.push({
      id,
      name: `Área ${String(i + 1).padStart(2, '0')} (#${id})`,
      category: 'Área',
      encounters: []
    });
  }
  return list;
}

export const BW_ROUTES = buildNeutralDualRoutes(5001, 39);
export const B2W2_ROUTES = buildNeutralDualRoutes(5101, 40);

export function registerGen5CustomPack(pack = {}) {
  if (!pack || typeof pack !== 'object') {
    throw new Error('Pacote de dados inválido.');
  }
  let speciesCount = 0;
  let routeCount = 0;

  if (pack.species && typeof pack.species === 'object') {
    for (const [idStr, name] of Object.entries(pack.species)) {
      const id = Number(idStr);
      if (Number.isFinite(id) && id > 0 && typeof name === 'string' && name.trim()) {
        GEN5_SPECIES_NAMES[id] = name.trim().slice(0, 32);
        speciesCount += 1;
      }
    }
  }

  if (pack.routes && typeof pack.routes === 'object') {
    const map = new Map();
    for (const [idStr, entry] of Object.entries(pack.routes)) {
      const id = Number(idStr);
      if (!Number.isFinite(id)) continue;
      const label = typeof entry === 'string' ? entry.trim() : String(entry?.name || '').trim();
      if (label) {
        map.set(id, label.slice(0, 48));
        routeCount += 1;
      }
    }
    for (const list of [BW_ROUTES, B2W2_ROUTES]) {
      for (const route of list) {
        if (map.has(route.id)) {
          route.name = map.get(route.id);
        }
      }
    }
  }

  return { speciesCount, routeCount };
}

export function getGen5Routes(gameVersion) {
  return gameVersion === 'b2w2' ? B2W2_ROUTES : BW_ROUTES;
}

export function getGen5SpeciesList() {
  return Object.entries(GEN5_SPECIES_NAMES)
    .map(([id, name]) => ({ id: Number(id), name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

const GEN5_BADGE_CACHE = new Map();

/**
 * Gera um ícone vetorial geométrico nítido e 100% offline (sem chamadas externas).
 */
export function buildGen5SpriteSvg(speciesId, label = '') {
  const key = `${speciesId}:${label}`;
  if (GEN5_BADGE_CACHE.has(key)) return GEN5_BADGE_CACHE.get(key);

  const safeName = String(label || GEN5_SPECIES_NAMES[Number(speciesId)] || `#${Number(speciesId) || 0}`);
  const initials = safeName
    .replace(/[^a-zA-Z0-9#]/g, '')
    .slice(0, 3)
    .toUpperCase() || 'SL';
  const hue = (Number(speciesId || 1) * 47) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><rect x="2" y="2" width="36" height="36" rx="9" fill="hsl(${hue} 42% 18%)" stroke="hsl(${hue} 65% 58%)" stroke-width="1.5"/><circle cx="20" cy="20" r="10" fill="hsl(${hue} 55% 28%)" opacity="0.65"/><text x="20" y="24" text-anchor="middle" font-family="ui-monospace, monospace" font-size="10" font-weight="700" fill="#f4f4ff">${initials}</text></svg>`;
  const uri = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  if (GEN5_BADGE_CACHE.size > 200) {
    const oldest = GEN5_BADGE_CACHE.keys().next().value;
    if (oldest !== undefined) GEN5_BADGE_CACHE.delete(oldest);
  }
  GEN5_BADGE_CACHE.set(key, uri);
  return uri;
}
