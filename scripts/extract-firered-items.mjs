#!/usr/bin/env node
/**
 * Extracts all Pokémon FireRed (pret/pokefirered) ground Poké Balls, hidden items,
 * and Poké Mart shop inventories (with prices and exact SaveBlock1 flag IDs)
 * into `public/js/data/firered-map-items.js`.
 */
import fs from 'node:fs';
import path from 'node:path';

const POKEFIRERED = process.argv[2] || '/tmp/pokefirered';
const OUT_FILE = process.argv[3] || path.resolve('public/js/data/firered-map-items.js');

// 1) Parse include/constants/flags.h
const flagValues = new Map();
{
  const flagsSrc = fs.readFileSync(path.join(POKEFIRERED, 'include/constants/flags.h'), 'utf8');
  const defRe = /^#define\s+(FLAG_[A-Z0-9_]+|SYS_FLAGS|TRAINER_FLAGS_START|FLAG_HIDDEN_ITEMS_START)\s+(.+)$/;
  for (const rawLine of flagsSrc.split('\n')) {
    const line = rawLine.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '').trim();
    const m = line.match(defRe);
    if (!m) continue;
    const name = m[1];
    let expr = m[2].trim();
    // Substitute previously defined identifiers
    expr = expr.replace(/\b([A-Z_][A-Z0-9_]*)\b/g, (tok) =>
      flagValues.has(tok) ? String(flagValues.get(tok)) : tok
    );
    if (/^[0-9xXa-fA-F+\-\s()]+$/.test(expr)) {
      try {
        // eslint-disable-next-line no-new-func
        const val = Function(`"use strict"; return (${expr});`)();
        if (Number.isInteger(val) && val >= 0) {
          flagValues.set(name, val);
        }
      } catch {
        // skip non-numeric macros
      }
    }
  }
}

// 2) Parse src/data/items.h for item names, prices, and TM/HM move names
const itemInfo = new Map(); // ITEM_CONST -> { name, price }
{
  const itemsSrc = fs.readFileSync(path.join(POKEFIRERED, 'src/data/items.h'), 'utf8');
  // Map TM/HM move descriptions (e.g., gItemDescription_ITEM_TM01 ... gMoveDescription_FocusPunch)
  const tmMoveMap = new Map();
  const tmRe = /gItemDescription_(ITEM_(?:TM|HM)\d+)\[\][^;]*;\s*extern const u8 gMoveDescription_([A-Za-z0-9]+)\[\]/g;
  for (const m of itemsSrc.matchAll(tmRe)) {
    const prettyMove = m[2].replace(/([a-z])([A-Z])/g, '$1 $2');
    tmMoveMap.set(m[1], prettyMove);
  }

  const blockRe = /\.name\s*=\s*_\("([^"]+)"\),\s*\.itemId\s*=\s*(ITEM_[A-Z0-9_]+),\s*\.price\s*=\s*(\d+)/g;
  for (const m of itemsSrc.matchAll(blockRe)) {
    const rawName = m[1];
    const itemConst = m[2];
    const price = Number(m[3]) || 0;
    const niceName = rawName
      .toLowerCase()
      .replace(/\b[a-z]/g, (c) => c.toUpperCase())
      .replace(/\bTm(\d+)\b/, (_, n) => `TM${n}`)
      .replace(/\bHm(\d+)\b/, (_, n) => `HM${n}`)
      .replace(/\bPp\b/g, 'PP')
      .replace(/\bHp\b/g, 'HP')
      .replace(/\bPoké\b/gi, 'Poké')
      .replace(/\bPoke\b/g, 'Poké')
      .replace(/\bSs\b/g, 'S.S.');
    const moveHint = tmMoveMap.get(itemConst);
    const displayName = moveHint ? `${niceName} (${moveHint})` : niceName;
    itemInfo.set(itemConst, { name: displayName, price });
  }
}

function resolveItemName(itemConst) {
  if (itemInfo.has(itemConst)) return itemInfo.get(itemConst).name;
  return itemConst
    .replace(/^ITEM_/, '')
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function resolveItemPrice(itemConst) {
  return itemInfo.get(itemConst)?.price || 0;
}

// 3) Parse item ball scripts (data/scripts/item_ball_scripts.inc + all data/maps/*/scripts.inc)
const scriptToItem = new Map(); // ScriptLabel -> { itemConst, qty }
function parseScriptsForItems(filePath) {
  if (!fs.existsSync(filePath)) return;
  const src = fs.readFileSync(filePath, 'utf8');
  let curLabel = null;
  for (const rawLine of src.split('\n')) {
    const line = rawLine.trim();
    const lbl = line.match(/^([A-Za-z0-9_]+)::?$/);
    if (lbl) {
      curLabel = lbl[1];
      continue;
    }
    if (curLabel) {
      const fi = line.match(/^finditem\s+(ITEM_[A-Z0-9_]+)(?:\s*,\s*(\d+))?/);
      if (fi) {
        scriptToItem.set(curLabel, { itemConst: fi[1], qty: fi[2] ? Number(fi[2]) : 1 });
        curLabel = null;
      }
    }
  }
}
parseScriptsForItems(path.join(POKEFIRERED, 'data/scripts/item_ball_scripts.inc'));
const mapDirs = fs.readdirSync(path.join(POKEFIRERED, 'data/maps'));
for (const dir of mapDirs) {
  parseScriptsForItems(path.join(POKEFIRERED, 'data/maps', dir, 'scripts.inc'));
}

// 4) Parse map_groups.json and every map.json + scripts.inc (for pokemarts)
const mapGroups = JSON.parse(fs.readFileSync(path.join(POKEFIRERED, 'data/maps/map_groups.json'), 'utf8'));

function humanizeMapSec(sec) {
  const clean = String(sec || '')
    .replace(/^MAPSEC_/, '')
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .replace(/\bMt\b/g, 'Mt.')
    .replace(/\bS S\b/g, 'S.S.')
    .replace(/\bRoute (\d+)\b/g, 'Route $1')
    .replace(/\bRocket\b/g, 'Rocket')
    .replace(/\bB(\d+)f\b/gi, 'B$1F')
    .replace(/\b(\d+)f\b/gi, '$1F');
  return clean || 'Kanto';
}

function humanizeMapName(dirName) {
  return String(dirName || '')
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/B (\d+)F/g, 'B$1F')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMartsFromScript(scriptFile, mapKey, mapName) {
  if (!fs.existsSync(scriptFile)) return [];
  const src = fs.readFileSync(scriptFile, 'utf8');
  const lines = src.split('\n');
  const labelsUsed = [];
  for (const raw of lines) {
    const m = raw.trim().match(/^pokemart\s+([A-Za-z0-9_]+)/);
    if (m && !labelsUsed.includes(m[1])) labelsUsed.push(m[1]);
  }
  if (labelsUsed.length === 0) return [];

  const labelItems = new Map();
  let curLabel = null;
  for (const raw of lines) {
    const line = raw.trim();
    const lbl = line.match(/^([A-Za-z0-9_]+)::?$/);
    if (lbl) {
      curLabel = lbl[1];
      continue;
    }
    if (curLabel && labelsUsed.includes(curLabel)) {
      const it = line.match(/^\.2byte\s+(ITEM_[A-Z0-9_]+)/);
      if (it) {
        if (it[1] === 'ITEM_NONE') {
          curLabel = null;
        } else {
          if (!labelItems.has(curLabel)) labelItems.set(curLabel, []);
          labelItems.get(curLabel).push({
            item: resolveItemName(it[1]),
            price: resolveItemPrice(it[1])
          });
        }
      }
    }
  }

  const shops = [];
  for (const lbl of labelsUsed) {
    const list = labelItems.get(lbl);
    if (!list || list.length === 0) continue;
    const rawSuffix = lbl.replace(/^.*_Items_?/, '');
    const suffixParts = rawSuffix.split('_').filter(Boolean);
    const tail = suffixParts.length > 0 ? suffixParts[suffixParts.length - 1] : '';
    const prettyShop = tail
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\bXItems\b/g, 'X-Items')
      .trim();
    const showSuffix = prettyShop && !mapName.toLowerCase().includes(prettyShop.toLowerCase());
    shops.push({
      mapKey,
      mapName,
      label: showSuffix ? `${mapName} · ${prettyShop}` : mapName,
      items: list
    });
  }
  return shops;
}

const mapMeta = {};
const sections = {};
let totalGround = 0;
let totalHidden = 0;
let totalShops = 0;

mapGroups.group_order.forEach((groupName, groupIdx) => {
  const mapsInGroup = mapGroups[groupName] || [];
  mapsInGroup.forEach((dirName, mapIdx) => {
    const mapJsonPath = path.join(POKEFIRERED, 'data/maps', dirName, 'map.json');
    if (!fs.existsSync(mapJsonPath)) return;
    const data = JSON.parse(fs.readFileSync(mapJsonPath, 'utf8'));
    const mapKey = `${groupIdx}:${mapIdx}`;
    const sec = data.region_map_section || `MAP_${dirName.toUpperCase()}`;
    const secName = humanizeMapSec(sec);
    const mapName = humanizeMapName(dirName);

    mapMeta[mapKey] = {
      name: mapName,
      section: sec,
      sectionName: secName
    };

    if (!sections[sec]) {
      sections[sec] = {
        name: secName,
        ground: [],
        hidden: [],
        shops: []
      };
    }

    const SPECIAL_GROUND_ITEMS = {
      RocketHideout_B4F_EventScript_SilphScope: 'ITEM_SILPH_SCOPE',
      RocketHideout_B4F_EventScript_LiftKey: 'ITEM_LIFT_KEY'
    };

    for (const obj of data.object_events || []) {
      if (obj.graphics_id !== 'OBJ_EVENT_GFX_ITEM_BALL') continue;
      const itemInfoFromScript = scriptToItem.get(obj.script);
      const specialItemConst = SPECIAL_GROUND_ITEMS[obj.script];
      // Skip non-item Poké Balls (Oak's 3 starter balls, Fighting Dojo Hitmon balls, Eevee gift ball, Power Plant Electrodes)
      if (!itemInfoFromScript && !specialItemConst) continue;
      const itemConst = itemInfoFromScript ? itemInfoFromScript.itemConst : specialItemConst;
      const itemName = resolveItemName(itemConst);
      const qty = itemInfoFromScript?.qty || 1;
      const flagId = flagValues.get(obj.flag) ?? null;
      sections[sec].ground.push({
        mapKey,
        mapName,
        x: Number(obj.x) || 0,
        y: Number(obj.y) || 0,
        item: itemName || 'Item',
        qty,
        flag: flagId
      });
      totalGround += 1;
    }

    for (const bg of data.bg_events || []) {
      if (bg.type !== 'hidden_item') continue;
      const flagId = flagValues.get(bg.flag) ?? null;
      sections[sec].hidden.push({
        mapKey,
        mapName,
        x: Number(bg.x) || 0,
        y: Number(bg.y) || 0,
        item: resolveItemName(bg.item),
        qty: Number(bg.quantity) || 1,
        flag: flagId,
        underfoot: Boolean(bg.underfoot)
      });
      totalHidden += 1;
    }

    const marts = extractMartsFromScript(
      path.join(POKEFIRERED, 'data/maps', dirName, 'scripts.inc'),
      mapKey,
      mapName
    );
    for (const shop of marts) {
      sections[sec].shops.push(shop);
      totalShops += 1;
    }
  });
});

// Remove empty sections to keep JS bundle lean
for (const sec of Object.keys(sections)) {
  const s = sections[sec];
  if (s.ground.length === 0 && s.hidden.length === 0 && s.shops.length === 0) {
    delete sections[sec];
  }
}

const outCode = `/**
 * Auto-generated from pret/pokefirered map data (${Object.keys(mapMeta).length} maps, ${totalGround} ground items, ${totalHidden} hidden items, ${totalShops} shops).
 * Maps (mapGroup:mapNum) to city/region sections with exact (x, y) coordinates, SaveBlock1 flag IDs, and Poké Mart inventories.
 */

export const FIRERED_MAP_META = ${JSON.stringify(mapMeta)};

export const FIRERED_SECTION_ITEMS = ${JSON.stringify(sections)};

/**
 * Resolves the current map and its grouped city/region items (ground Poké Balls, hidden items, and shops).
 */
export function getFireRedLocationItems(mapGroup, mapNum) {
  const key = \`\${Number(mapGroup)}:\${Number(mapNum)}\`;
  const meta = FIRERED_MAP_META[key];
  if (!meta) return null;
  const sec = FIRERED_SECTION_ITEMS[meta.section] || {
    name: meta.sectionName,
    ground: [],
    hidden: [],
    shops: []
  };
  return {
    mapKey: key,
    mapName: meta.name,
    section: meta.section,
    sectionName: meta.sectionName,
    ground: sec.ground || [],
    hidden: sec.hidden || [],
    shops: sec.shops || []
  };
}

/**
 * Computes live compass arrow and step distance from player (px, py) to item (ix, iy) on the same map.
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
    return { arrow, label: \`1 passo \${dir}!\`, dx, dy, dist: 1 };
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
  if (dx !== 0) parts.push(\`\${Math.abs(dx)} \${dx > 0 ? 'dir' : 'esq'}\`);
  if (dy !== 0) parts.push(\`\${Math.abs(dy)} \${dy > 0 ? 'baixo' : 'cima'}\`);
  return { arrow, label: parts.join(', '), dx, dy, dist: manhattan };
}
`;

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, outCode, 'utf8');
console.log(
  `[extract-firered-items] OK -> ${OUT_FILE} (${(outCode.length / 1024).toFixed(1)} KB): ` +
    `${Object.keys(mapMeta).length} maps, ${totalGround} ground, ${totalHidden} hidden, ${totalShops} shops`
);
