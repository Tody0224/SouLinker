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
const flagValues = new Map([['MAX_TRAINERS_COUNT', 768]]);
{
  const flagsSrc = fs.readFileSync(path.join(POKEFIRERED, 'include/constants/flags.h'), 'utf8');
  const defRe = /^#define\s+(FLAG_[A-Za-z0-9_]+|SYS_FLAGS|TRAINER_FLAGS_START|TRAINER_FLAGS_END|FLAG_HIDDEN_ITEMS_START)\s+(.+)$/;
  for (const rawLine of flagsSrc.split('\n')) {
    const line = rawLine.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '').trim();
    const m = line.match(defRe);
    if (!m) continue;
    const name = m[1];
    let expr = m[2].trim();
    // Substitute previously defined identifiers
    expr = expr.replace(/\b([A-Z_][A-Za-z0-9_]*)\b/g, (tok) =>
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

// 1b) Parse include/constants/vars.h (for the few NPCs tracked by SaveBlock1 vars instead of flags)
const varValues = new Map();
{
  const varsSrc = fs.readFileSync(path.join(POKEFIRERED, 'include/constants/vars.h'), 'utf8');
  const defRe = /^#define\s+(VAR_[A-Z0-9_]+|VARS_START|TEMP_VARS_START)\s+(.+)$/;
  for (const rawLine of varsSrc.split('\n')) {
    const line = rawLine.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '').trim();
    const m = line.match(defRe);
    if (!m) continue;
    const name = m[1];
    let expr = m[2].trim();
    expr = expr.replace(/\b([A-Z_][A-Z0-9_]*)\b/g, (tok) =>
      varValues.has(tok) ? String(varValues.get(tok)) : tok
    );
    if (/^[0-9xXa-fA-F+\-\s()]+$/.test(expr)) {
      try {
        // eslint-disable-next-line no-new-func
        const val = Function(`"use strict"; return (${expr});`)();
        if (Number.isInteger(val) && val >= 0) {
          varValues.set(name, val);
        }
      } catch {
        // skip non-numeric macros
      }
    }
  }
}

// 2) Parse src/data/party_menu.h (sTMHMMoves[]) + src/data/items.h for exact item names & prices
const itemInfo = new Map(); // ITEM_CONST -> { name, price }
{
  const tmMoveMap = new Map();
  const partyMenuSrc = fs.readFileSync(path.join(POKEFIRERED, 'src/data/party_menu.h'), 'utf8');
  const tmTableMatch = partyMenuSrc.match(/static const u16 sTMHMMoves\[\]\s*=\s*\{([\s\S]*?)\};/);
  if (tmTableMatch) {
    const moves = [...tmTableMatch[1].matchAll(/MOVE_([A-Z0-9_]+)/g)].map((m) =>
      m[1]
        .toLowerCase()
        .replace(/_/g, ' ')
        .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    );
    moves.forEach((moveName, idx) => {
      if (idx < 50) {
        const key = `ITEM_TM${String(idx + 1).padStart(2, '0')}`;
        tmMoveMap.set(key, moveName);
      } else {
        const key = `ITEM_HM${String(idx - 49).padStart(2, '0')}`;
        tmMoveMap.set(key, moveName);
      }
    });
  }

  const itemsSrc = fs.readFileSync(path.join(POKEFIRERED, 'src/data/items.h'), 'utf8');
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
      .replace(/\bTv\b/g, 'TV')
      .replace(/\bVs\b/g, 'Vs.')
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

function parseScriptLabels(filePath, targetMap) {
  if (!fs.existsSync(filePath)) return;
  const src = fs.readFileSync(filePath, 'utf8');
  let curLabel = null;
  for (const rawLine of src.split('\n')) {
    const line = rawLine.trim();
    const lbl = line.match(/^([A-Za-z0-9_]+)::?$/);
    if (lbl) {
      curLabel = lbl[1];
      if (!targetMap.has(curLabel)) targetMap.set(curLabel, []);
      continue;
    }
    if (curLabel) targetMap.get(curLabel).push(line);
  }
}

// 3) Parse item ball scripts + shared event scripts (data/event_scripts.s, data/scripts/*.inc)
const globalScriptLabels = new Map();
parseScriptLabels(path.join(POKEFIRERED, 'data/event_scripts.s'), globalScriptLabels);
const scriptsDir = path.join(POKEFIRERED, 'data/scripts');
if (fs.existsSync(scriptsDir)) {
  for (const f of fs.readdirSync(scriptsDir)) {
    if (f.endsWith('.inc')) parseScriptLabels(path.join(scriptsDir, f), globalScriptLabels);
  }
}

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

// 4) Parse map_groups.json and every map.json + scripts.inc (for pokemarts & item-giving NPCs)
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

function formatSpeciesName(speciesConst) {
  const raw = String(speciesConst || '').replace(/^SPECIES_/, '');
  const SPECIAL = {
    MR_MIME: 'Mr. Mime',
    FARFETCHD: "Farfetch'd",
    NIDORAN_M: 'Nidoran♂',
    NIDORAN_F: 'Nidoran♀'
  };
  if (SPECIAL[raw]) return SPECIAL[raw];
  return raw
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function formatMoveName(moveConst) {
  const raw = String(moveConst || '').replace(/^(?:MOVETUTOR|MOVE)_/, '');
  const SPECIAL = {
    DOUBLE_EDGE: 'Double-Edge',
    SOFT_BOILED: 'Softboiled'
  };
  if (SPECIAL[raw]) return SPECIAL[raw];
  return raw
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

// 3b) Parse src/data/ingame_trades.h
const ingameTradeDefs = new Map();
{
  const tradeSrc = fs.readFileSync(path.join(POKEFIRERED, 'src/data/ingame_trades.h'), 'utf8');
  for (const m of tradeSrc.matchAll(/\[INGAME_TRADE_([A-Z0-9_]+)\]\s*=\s*\{([\s\S]*?)\n\s*\}/g)) {
    const tradeKey = `INGAME_TRADE_${m[1]}`;
    const sp = m[2].match(/\.species\s*=\s*(SPECIES_[A-Z0-9_]+)/)?.[1];
    const req = m[2].match(/\.requestedSpecies\s*=\s*(SPECIES_[A-Z0-9_]+)/)?.[1];
    const nickRaw = m[2].match(/\.nickname\s*=\s*_\("([^"]+)"\)/)?.[1] || '';
    const heldConst = m[2].match(/\.heldItem\s*=\s*(ITEM_[A-Z0-9_]+)/)?.[1] || 'ITEM_NONE';
    const nickname = nickRaw
      .toLowerCase()
      .replace(/\b[a-z]/g, (c) => c.toUpperCase());
    ingameTradeDefs.set(tradeKey, {
      give: formatSpeciesName(req),
      receive: formatSpeciesName(sp),
      nickname,
      heldItem: heldConst !== 'ITEM_NONE' ? resolveItemName(heldConst) : null
    });
  }
}

// 3c) Parse data/scripts/move_tutors.inc for tutor move & flag mapping
const moveTutorLabelInfo = new Map();
{
  const mtSrc = fs.readFileSync(path.join(POKEFIRERED, 'data/scripts/move_tutors.inc'), 'utf8');
  let cur = null;
  for (const raw of mtSrc.split('\n')) {
    const line = raw.trim();
    const lbl = line.match(/^([A-Za-z0-9_]+)::?$/);
    if (lbl) {
      cur = lbl[1];
      continue;
    }
    if (!cur) continue;
    if (!moveTutorLabelInfo.has(cur)) moveTutorLabelInfo.set(cur, { move: null, flagName: null });
    const info = moveTutorLabelInfo.get(cur);
    const mv = line.match(/^setvar\s+VAR_0x8005,\s*(MOVETUTOR_[A-Z0-9_]+)/);
    if (mv) info.move = formatMoveName(mv[1]);
    const fl = line.match(/^(?:goto_if_set|setflag)\s+(FLAG_(?:TUTOR_[A-Z0-9_]+|LEARNED_ALL_MOVES_AT_CAPE_BRINK))/);
    if (fl && !info.flagName) info.flagName = fl[1];
  }
  if (moveTutorLabelInfo.has('TwoIsland_CapeBrink_House_EventScript_StarterTutor')) {
    moveTutorLabelInfo.get('TwoIsland_CapeBrink_House_EventScript_StarterTutor').move =
      'Frenzy Plant / Blast Burn / Hydro Cannon';
  }
}

const SERVICE_NPCS_BY_SCRIPT = {
  LavenderTown_House2_EventScript_NameRater: {
    npc: 'Name Rater',
    service: 'Renomear Pokémon'
  },
  FuchsiaCity_House3_EventScript_MoveDeleter: {
    npc: 'Move Deleter',
    service: 'Esquecer golpes / HMs'
  },
  TwoIsland_House_EventScript_MoveManiac: {
    npc: 'Move Relearner',
    service: 'Relembrar golpes (2 Tiny / 1 Big Mushroom)'
  },
  CinnabarIsland_PokemonLab_ExperimentRoom_EventScript_FossilScientist: {
    npc: 'Cientista de Fósseis',
    service: 'Reviver Dome, Helix e Old Amber'
  },
  Route5_PokemonDayCare_EventScript_DaycareMan: {
    npc: 'Day-Care (Rota 5)',
    service: 'Treinar 1 Pokémon por passos'
  },
  FourIsland_PokemonDayCare_EventScript_DaycareWoman: {
    npc: 'Day-Care (Ilha 4)',
    service: 'Criação de Ovos (2 Pokémon)'
  },
  CeladonCity_GameCorner_PrizeRoom_EventScript_PrizeClerkMons: {
    npc: 'Balcão de Prêmios',
    service: 'Trocar Coins por Pokémon, TMs e Itens'
  }
};

const EXTRA_MAP_SERVICES = {
  PalletTown_RivalsHouse: [
    { x: 10, y: 6, npc: 'Massagem da Daisy', service: 'Aumenta amizade (pós-Liga)' }
  ],
  CeladonCity_DepartmentStore_Roof: [
    { x: 11, y: 3, npc: 'Máquinas de Bebida', service: 'Fresh Water, Soda Pop e Lemonade' }
  ]
};

const EXTRA_MAP_SHOPS = {
  CeladonCity_DepartmentStore_Roof: [
    {
      label: 'Celadon Dept. Store Roof · Máquinas de Bebida',
      currency: 'money',
      items: [
        { item: 'Fresh Water', price: 200 },
        { item: 'Soda Pop', price: 300 },
        { item: 'Lemonade', price: 350 }
      ]
    }
  ],
  CeladonCity_GameCorner_PrizeRoom: [
    {
      label: 'Game Corner · Prêmios (Pokémon)',
      currency: 'coins',
      items: [
        { item: 'Abra (Lv.9)', price: 180 },
        { item: 'Clefairy (Lv.8)', price: 500 },
        { item: 'Dratini (Lv.18)', price: 2800 },
        { item: 'Scyther (Lv.25)', price: 5500 },
        { item: 'Porygon (Lv.26)', price: 9999 }
      ]
    },
    {
      label: 'Game Corner · Prêmios (TMs)',
      currency: 'coins',
      items: [
        { item: 'TM13 (Ice Beam)', price: 4000 },
        { item: 'TM23 (Iron Tail)', price: 3500 },
        { item: 'TM24 (Thunderbolt)', price: 4000 },
        { item: 'TM30 (Shadow Ball)', price: 4500 },
        { item: 'TM35 (Flamethrower)', price: 4000 }
      ]
    },
    {
      label: 'Game Corner · Prêmios (Itens)',
      currency: 'coins',
      items: [
        { item: 'Smoke Ball', price: 800 },
        { item: 'Miracle Seed', price: 1000 },
        { item: 'Charcoal', price: 1000 },
        { item: 'Mystic Water', price: 1000 },
        { item: 'Yellow Flute', price: 1600 }
      ]
    }
  ]
};

const STATIC_ENCOUNTERS_BY_SCRIPT = {
  Route12_EventScript_Snorlax: { species: 'Snorlax', level: 30, note: 'Requer Poké Flute' },
  Route16_EventScript_Snorlax: { species: 'Snorlax', level: 30, note: 'Requer Poké Flute' },
  SeafoamIslands_B4F_EventScript_Articuno: { species: 'Articuno', level: 50, legendary: true },
  PowerPlant_EventScript_Zapdos: { species: 'Zapdos', level: 50, legendary: true },
  PowerPlant_EventScript_Electrode1: { species: 'Electrode', level: 34, note: 'Disfarçado de Poké Ball' },
  PowerPlant_EventScript_Electrode2: { species: 'Electrode', level: 34, note: 'Disfarçado de Poké Ball' },
  MtEmber_Summit_EventScript_Moltres: { species: 'Moltres', level: 50, legendary: true },
  CeruleanCave_B1F_EventScript_Mewtwo: { species: 'Mewtwo', level: 70, legendary: true },
  ThreeIsland_BerryForest_EventScript_Lostelle: { species: 'Hypno', level: 30, note: 'Evento da Lostelle' }
};

const NPC_NAME_OVERRIDES = {
  Captain: 'Capitão',
  President: 'Presidente Silph',
  Attendant: 'Atendente',
  Lostelle: 'Lostelle',
  Gideon: 'Gideon',
  Prospector: 'Garimpeiro',
  RockSmashMan: 'Homem do Rock Smash',
  TutorialOldMan: 'Velho do Tutorial',
  Grunt: 'Rocket Grunt',
  AntiBiker1: 'Morador',
  MartClerk: 'Balconista do Mart',
  Rocket: 'Rocket (Ponte)',
  MemorialMan: 'Homem do Memorial',
  Daisy: 'Daisy',
  ProfOak: 'Prof. Oak',
  OldAmberScientist: 'Cientista (Old Amber)',
  Clerk: 'Dono da Bike Shop',
  BerryPowderMan: 'Homem das Berries',
  MrFuji: 'Mr. Fuji',
  FishingGuru: 'Fishing Guru',
  VSSeekerWoman: 'Moça do Vs. Seeker',
  Chairman: 'Presidente Fan Club',
  LtSurge: 'Lt. Surge',
  TeaWoman: 'Senhora do Chá',
  CoinCaseMan: 'Homem da Coin Case',
  Warden: 'Warden',
  FishingGurusBrother: 'Irmão do Fishing Guru',
  FishingGuruBrother: 'Irmão do Fishing Guru',
  MrPsychic: 'Mr. Psychic',
  Aide: 'Aide do Prof. Oak',
  Lass: 'Lass',
  Woman: 'Garota da Casa',
  Bill: 'Bill',
  Celio: 'Celio',
  LostellesDaddy: 'Pai da Lostelle',
  Beauty: 'Beauty',
  ThirstyGirl: 'Garota com Sede',
  Copycat: 'Copycat'
};

function humanizeNpcName(scriptLabel) {
  const raw = String(scriptLabel || '').replace(/^.*_EventScript_/, '');
  if (NPC_NAME_OVERRIDES[raw]) return NPC_NAME_OVERRIDES[raw];
  return humanizeMapName(raw) || 'NPC';
}

const SPECIAL_NPC_GIFTS = {
  CeladonCity_DepartmentStore_Roof_EventScript_ThirstyGirl: [
    { itemConst: 'ITEM_TM16', qty: 1, flagName: 'FLAG_GOT_TM16_FROM_THIRSTY_GIRL' },
    { itemConst: 'ITEM_TM20', qty: 1, flagName: 'FLAG_GOT_TM20_FROM_THIRSTY_GIRL' },
    { itemConst: 'ITEM_TM33', qty: 1, flagName: 'FLAG_GOT_TM33_FROM_THIRSTY_GIRL' }
  ],
  Route12_FishingHouse_EventScript_FishingGuruBrother: [
    { itemConst: 'ITEM_SUPER_ROD', qty: 1, flagName: 'FLAG_GOT_SUPER_ROD' },
    { itemConst: 'ITEM_NET_BALL', qty: 1, flagName: 'FLAG_GOT_RECORD_SETTING_MAGIKARP' }
  ]
};

const NPC_VAR_TRACKERS = {
  PalletTown_RivalsHouse_EventScript_Daisy: {
    varName: 'VAR_MAP_SCENE_PALLET_TOWN_RIVALS_HOUSE',
    varMin: 2,
    x: 5,
    y: 4
  },
  ViridianCity_EventScript_TutorialOldMan: {
    varName: 'VAR_MAP_SCENE_VIRIDIAN_CITY_OLD_MAN',
    varMin: 2
  },
  Route24_EventScript_Rocket: {
    varName: 'VAR_MAP_SCENE_ROUTE24',
    varMin: 1
  }
};

function walkScriptTree(startLabel, labelsMap) {
  const visited = new Set();
  const stack = [startLabel];
  const grants = [];
  const flags = [];
  let tradeKey = null;
  let tutorHit = null;

  while (stack.length > 0) {
    const lbl = stack.pop();
    if (!lbl || visited.has(lbl)) continue;
    visited.add(lbl);

    const tutorMeta = moveTutorLabelInfo.get(lbl);
    if (tutorMeta && tutorMeta.move && !tutorHit) {
      tutorHit = tutorMeta;
    }

    const body = labelsMap.get(lbl);
    if (!body) continue;
    for (const l of body) {
      let m = l.match(/^giveitem_msg\s+[^,]+,\s*(ITEM_[A-Z0-9_]+)(?:\s*,\s*(\d+))?/);
      if (m) {
        grants.push({ itemConst: m[1], qty: m[2] ? Number(m[2]) : 1 });
      } else if ((m = l.match(/^(?:giveitem|additem)\s+(ITEM_[A-Z0-9_]+)(?:\s*,\s*(\d+))?/))) {
        grants.push({ itemConst: m[1], qty: m[2] ? Number(m[2]) : 1 });
      }
      const tr = l.match(/^setvar\s+VAR_0x8008,\s*(INGAME_TRADE_[A-Z0-9_]+)/);
      if (tr && !tradeKey) tradeKey = tr[1];

      const sf = l.match(/^(?:setflag|checkflag|goto_if_set)\s+(FLAG_[A-Za-z0-9_]+)/);
      if (sf) flags.push(sf[1]);

      const jmp = l.match(
        /^(?:goto|call|case|goto_if_eq|goto_if_ne|goto_if_set|goto_if_unset|goto_if_lt|goto_if_ge|goto_if_gt|goto_if_le|call_if_eq|call_if_ne|call_if_set|call_if_unset|trainerbattle_[a-z_]+)\s+(?:[^,]+,\s*)*([A-Za-z0-9_]+)$/
      );
      if (jmp && labelsMap.has(jmp[1])) stack.push(jmp[1]);
    }
  }
  const uniqueFlags = [...new Set(flags)];
  const bestGiftFlagName =
    uniqueFlags.find((f) => /^FLAG_GOT_/.test(f) && !/_DUP$/.test(f)) ||
    uniqueFlags.find((f) => /^FLAG_(?:GOT_|RECOVERED_|RESCUED_|SYS_POKEDEX_GET|SYS_SEVII_MAP_4567)/.test(f)) ||
    null;
  const bestTradeFlagName = uniqueFlags.find((f) => /^FLAG_DID_/.test(f)) || null;
  return { grants, bestGiftFlagName, tradeKey, bestTradeFlagName, tutorHit };
}

const mapMeta = {};
const sections = {};
let totalGround = 0;
let totalHidden = 0;
let totalNpcs = 0;
let totalTrades = 0;
let totalTutors = 0;
let totalServices = 0;
let totalStatics = 0;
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
        npcs: [],
        trades: [],
        tutors: [],
        services: [],
        statics: [],
        shops: []
      };
    }

    const SPECIAL_GROUND_ITEMS = {
      RocketHideout_B4F_EventScript_SilphScope: 'ITEM_SILPH_SCOPE',
      RocketHideout_B4F_EventScript_LiftKey: 'ITEM_LIFT_KEY'
    };

    const mapLabels = new Map(globalScriptLabels);
    parseScriptLabels(path.join(POKEFIRERED, 'data/maps', dirName, 'scripts.inc'), mapLabels);
    const seenNpcScriptItems = new Set();

    for (const obj of data.object_events || []) {
      // Static / Legendary encounters (including Power Plant disguised Electrodes!)
      if (STATIC_ENCOUNTERS_BY_SCRIPT[obj.script]) {
        const st = STATIC_ENCOUNTERS_BY_SCRIPT[obj.script];
        const flagId = flagValues.get(obj.flag) ?? null;
        sections[sec].statics.push({
          mapKey,
          mapName,
          x: Number(obj.x) || 0,
          y: Number(obj.y) || 0,
          species: st.species,
          level: st.level,
          legendary: Boolean(st.legendary),
          note: st.note || null,
          flag: flagId
        });
        totalStatics += 1;
        // Note: Lostelle in Berry Forest also gives an Iapapa Berry, so allow falling through for non-item-ball scripts
        if (obj.graphics_id === 'OBJ_EVENT_GFX_ITEM_BALL') continue;
      }

      if (obj.graphics_id === 'OBJ_EVENT_GFX_ITEM_BALL') {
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
        continue;
      }

      if (obj.graphics_id === 'OBJ_EVENT_GFX_FOSSIL') continue;
      // Bill appears twice in SeaCottage (Clefairy before transform + Bill after); keep Bill's actual giver position
      if (obj.script === 'Route25_SeaCottage_EventScript_Bill' && obj.graphics_id === 'OBJ_EVENT_GFX_CLEFAIRY') {
        continue;
      }
      if (!obj.script || obj.script === '0x0') continue;

      // Utility / Service NPCs
      if (SERVICE_NPCS_BY_SCRIPT[obj.script]) {
        const svc = SERVICE_NPCS_BY_SCRIPT[obj.script];
        sections[sec].services.push({
          mapKey,
          mapName,
          x: Number(obj.x) || 0,
          y: Number(obj.y) || 0,
          npc: svc.npc,
          service: svc.service
        });
        totalServices += 1;
      }

      const npcName = humanizeNpcName(obj.script);
      const varCfg = NPC_VAR_TRACKERS[obj.script] || null;
      const objX = varCfg && Number.isFinite(varCfg.x) ? varCfg.x : Number(obj.x) || 0;
      const objY = varCfg && Number.isFinite(varCfg.y) ? varCfg.y : Number(obj.y) || 0;

      const walked = walkScriptTree(obj.script, mapLabels);

      // In-game trade NPCs
      if (walked.tradeKey && ingameTradeDefs.has(walked.tradeKey)) {
        const td = ingameTradeDefs.get(walked.tradeKey);
        const flagId = walked.bestTradeFlagName ? (flagValues.get(walked.bestTradeFlagName) ?? null) : null;
        sections[sec].trades.push({
          mapKey,
          mapName,
          x: Number(obj.x) || 0,
          y: Number(obj.y) || 0,
          npc: npcName,
          give: td.give,
          receive: td.receive,
          nickname: td.nickname,
          heldItem: td.heldItem,
          flag: flagId
        });
        totalTrades += 1;
      }

      // Move Tutor NPCs
      if (walked.tutorHit && walked.tutorHit.move) {
        const flagId = walked.tutorHit.flagName ? (flagValues.get(walked.tutorHit.flagName) ?? null) : null;
        sections[sec].tutors.push({
          mapKey,
          mapName,
          x: Number(obj.x) || 0,
          y: Number(obj.y) || 0,
          npc: obj.script.includes('Copycat') ? 'Copycat' : `Tutor (${walked.tutorHit.move.split(' / ')[0]})`,
          move: walked.tutorHit.move,
          flag: flagId
        });
        totalTutors += 1;
      }

      // Item-giving NPCs
      let entries = null;
      if (SPECIAL_NPC_GIFTS[obj.script]) {
        entries = SPECIAL_NPC_GIFTS[obj.script].map((g) => ({
          itemConst: g.itemConst,
          qty: g.qty || 1,
          flagId: flagValues.get(g.flagName) ?? null
        }));
      } else if (walked.grants.length > 0) {
        const flagId = walked.bestGiftFlagName ? (flagValues.get(walked.bestGiftFlagName) ?? null) : null;
        entries = walked.grants.map((g) => ({
          itemConst: g.itemConst,
          qty: g.qty || 1,
          flagId
        }));
      }

      if (entries) {
        for (const ent of entries) {
          const dedupKey = `${obj.script}:${ent.itemConst}`;
          if (seenNpcScriptItems.has(dedupKey)) continue;
          seenNpcScriptItems.add(dedupKey);
          const npcEntry = {
            mapKey,
            mapName,
            x: objX,
            y: objY,
            npc: npcName,
            item: resolveItemName(ent.itemConst),
            qty: ent.qty,
            flag: ent.flagId
          };
          if (varCfg && varValues.has(varCfg.varName)) {
            npcEntry.var = varValues.get(varCfg.varName);
            npcEntry.varMin = varCfg.varMin;
          }
          sections[sec].npcs.push(npcEntry);
          totalNpcs += 1;
        }
      }
    }

    for (const extraSvc of EXTRA_MAP_SERVICES[dirName] || []) {
      sections[sec].services.push({
        mapKey,
        mapName,
        x: extraSvc.x,
        y: extraSvc.y,
        npc: extraSvc.npc,
        service: extraSvc.service
      });
      totalServices += 1;
    }

    for (const bg of data.bg_events || []) {
      if (bg.type !== 'hidden_item') continue;
      const flagId = flagValues.get(bg.flag) ?? null;
      const hiddenName =
        bg.item === 'ITEM_NONE' && /COINS/i.test(String(bg.flag || ''))
          ? 'Coins'
          : resolveItemName(bg.item);
      sections[sec].hidden.push({
        mapKey,
        mapName,
        x: Number(bg.x) || 0,
        y: Number(bg.y) || 0,
        item: hiddenName,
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
    for (const extraShop of EXTRA_MAP_SHOPS[dirName] || []) {
      sections[sec].shops.push({
        mapKey,
        mapName,
        label: extraShop.label,
        currency: extraShop.currency || 'money',
        items: extraShop.items
      });
      totalShops += 1;
    }
  });
});

// Remove empty sections to keep JS bundle lean
for (const sec of Object.keys(sections)) {
  const s = sections[sec];
  if (
    s.ground.length === 0 &&
    s.hidden.length === 0 &&
    s.npcs.length === 0 &&
    s.trades.length === 0 &&
    s.tutors.length === 0 &&
    s.services.length === 0 &&
    s.statics.length === 0 &&
    s.shops.length === 0
  ) {
    delete sections[sec];
  }
}

const outCode = `/**
 * Auto-generated from pret/pokefirered map data (${Object.keys(mapMeta).length} maps, ${totalGround} ground items, ${totalHidden} hidden items, ${totalNpcs} NPC gifts, ${totalTrades} trades, ${totalTutors} move tutors, ${totalServices} services, ${totalStatics} static encounters, ${totalShops} shops).
 * Maps (mapGroup:mapNum) to city/region sections with exact (x, y) coordinates, SaveBlock1 flag/var IDs, and Poké Mart inventories.
 */

export const FIRERED_MAP_META = ${JSON.stringify(mapMeta)};

export const FIRERED_SECTION_ITEMS = ${JSON.stringify(sections)};

/**
 * Resolves the current map and its grouped city/region resources (ground items, hidden items, NPC gifts, trades, move tutors, services, statics, and shops).
 */
export function getFireRedLocationItems(mapGroup, mapNum) {
  const key = \`\${Number(mapGroup)}:\${Number(mapNum)}\`;
  const meta = FIRERED_MAP_META[key];
  if (!meta) return null;
  const sec = FIRERED_SECTION_ITEMS[meta.section] || {
    name: meta.sectionName,
    ground: [],
    hidden: [],
    npcs: [],
    trades: [],
    tutors: [],
    services: [],
    statics: [],
    shops: []
  };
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
    shops: sec.shops || []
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
    `${Object.keys(mapMeta).length} maps, ${totalGround} ground, ${totalHidden} hidden, ${totalNpcs} NPC gifts, ` +
    `${totalTrades} trades, ${totalTutors} tutors, ${totalServices} services, ${totalStatics} statics, ${totalShops} shops`
);
