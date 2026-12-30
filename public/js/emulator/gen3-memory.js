import {
  decodeGbaString,
  encodeGbaString,
  getSpeciesName,
  internalToNationalSpeciesId,
  mapCoordsToRouteId
} from '../data/routes-gen3.js';
import { getQuetzalNationalId, getQuetzalSpeciesName } from '../data/species-quetzal.js';

import {
  GEN3_MAX_PARTY,
  GEN3_PARTY_SLOT_SIZE,
  base64ToBytes,
  bytesToBase64,
  detectDoubleBattleControllerTurn
} from './gen3-coop-battle.js';

export const GEN3_OFFSETS = {
  emerald: {
    partyCount: 0x020244E9,
    partyBase: 0x020244EC,        // 6 slots x 100 bytes
    battleTypeFlags: 0x02022FEC,  // retém flags da última batalha após terminar
    battleOutcome: 0x0202433A,    // 0 = em andamento; != 0 = batalha encerrada (vitória/derrota/fuga/captura)
    mainInBattle: 0x030026F9,     // gMain.inBattle (bit 0x02)
    objectEventsBase: 0x02037360, // gObjectEvents[0] (player sprite/facing/coords)
    saveBlock1Ptr: 0x03005D8C,
    saveBlock2Ptr: 0x03005D90,
    pokemonStoragePtr: 0x03005D94,
    optionsTextSpeedOffset: 0x14, // Bits 0..2 (0x07): 0 = SLOW, 1 = MID, 2 = FAST
    optionsTextSpeedMask: 0x07,
    optionsTextSpeedFast: 0x02,
    optionsBattleOffset: 0x15,    // Bit 1 (0x02): 0 = SHIFT, 1 = SET
    optionsBattleSetMask: 0x02,
    flagsOffset: 0x1270,          // SaveBlock1.flags
    trainerFlagsOffset: 0x1310,   // SaveBlock1.flags + (0x500 >> 3): 864 treinadores (108 bytes)
    trainerFlagsLength: 108,
    badgeFlagStart: 0x867         // FLAG_BADGE01_GET..08
  },
  firered: {
    partyCount: 0x02024029,
    partyBase: 0x02024284,        // 6 slots x 100 bytes
    battleTypeFlags: 0x02022B4C,  // retém flags da última batalha após terminar
    battleOutcome: 0x02023E8A,    // 0 = em andamento; != 0 = batalha encerrada
    mainInBattle: 0x03003529,     // gMain.inBattle (bit 0x02)
    objectEventsBase: 0x02036E38, // gObjectEvents[0]
    saveBlock1Ptr: 0x03005008,
    saveBlock2Ptr: 0x0300500C,
    pokemonStoragePtr: 0x03005010,
    optionsTextSpeedOffset: 0x14, // Bits 0..2 (0x07): 0 = SLOW, 1 = MID, 2 = FAST
    optionsTextSpeedMask: 0x07,
    optionsTextSpeedFast: 0x02,
    optionsBattleOffset: 0x15,    // Bit 1 (0x02): 0 = SHIFT, 1 = SET
    optionsBattleSetMask: 0x02,
    flagsOffset: 0x0EE0,          // SaveBlock1.flags
    varsOffset: 0x1000,           // SaveBlock1.vars (256 u16 = 512 bytes, VARS_START = 0x4000)
    trainerFlagsOffset: 0x0F80,   // SaveBlock1.flags + (0x500 >> 3): 768 treinadores (96 bytes)
    trainerFlagsLength: 96,
    badgeFlagStart: 0x820         // FLAG_BADGE01_GET..08
  },
  firered_slnet: {
    partyCount: 0x020395F9,
    partyBase: 0x02039854,        // 6 slots x 100 bytes (pokefirered_modern.map)
    battleTypeFlags: 0x0201F374,
    battleOutcome: 0x020206B8,
    mainInBattle: 0x03004909,     // gMain (0x030044D0) + 0x439
    objectEventsBase: 0x02025AB8, // gObjectEvents[0]
    saveBlock1Ptr: 0x03006E58,
    saveBlock2Ptr: 0x03006E5C,
    pokemonStoragePtr: 0x03006E60,
    optionsTextSpeedOffset: 0x14,
    optionsTextSpeedMask: 0x07,
    optionsTextSpeedFast: 0x02,
    optionsBattleOffset: 0x15,
    optionsBattleSetMask: 0x02,
    flagsOffset: 0x0EE0,          // SaveBlock1.flags (288 bytes = 2304 flags)
    varsOffset: 0x1000,           // SaveBlock1.vars (256 u16 = 512 bytes, VARS_START = 0x4000)
    trainerFlagsOffset: 0x0F80,
    trainerFlagsLength: 96,
    badgeFlagStart: 0x820
  }
};

export const QUETZAL_OFFSETS = {
  partyCount: 0x020235B5,
  partyBase: 0x020235B8,
  partySlotSize: 104,
  badgeOffsetInSb1: 0x014F // bit 7 de 0x14F + bits 0..6 de 0x150 (Hoenn badges no Quetzal)
};

const SUBSTRUCTURE_ORDERS = [
  'GAEM', 'GAME', 'GEAM', 'GEMA', 'GMAE', 'GMEA',
  'AGEM', 'AGME', 'AEGM', 'AEMG', 'AMGE', 'AMEG',
  'EGAM', 'EGMA', 'EAGM', 'EAMG', 'EMGA', 'EMAG',
  'MGAE', 'MGEA', 'MAGE', 'MAEG', 'MEGA', 'MEAG'
];

export const GEN3_NATURES = [
  { name: 'Hardy',   up: null,    down: null },
  { name: 'Lonely',  up: 'atk',   down: 'def' },
  { name: 'Brave',   up: 'atk',   down: 'spd' },
  { name: 'Adamant', up: 'atk',   down: 'spAtk' },
  { name: 'Naughty', up: 'atk',   down: 'spDef' },
  { name: 'Bold',    up: 'def',   down: 'atk' },
  { name: 'Docile',  up: null,    down: null },
  { name: 'Relaxed', up: 'def',   down: 'spd' },
  { name: 'Impish',  up: 'def',   down: 'spAtk' },
  { name: 'Lax',     up: 'def',   down: 'spDef' },
  { name: 'Timid',   up: 'spd',   down: 'atk' },
  { name: 'Hasty',   up: 'spd',   down: 'def' },
  { name: 'Serious', up: null,    down: null },
  { name: 'Jolly',   up: 'spd',   down: 'spAtk' },
  { name: 'Naive',   up: 'spd',   down: 'spDef' },
  { name: 'Modest',  up: 'spAtk', down: 'atk' },
  { name: 'Mild',    up: 'spAtk', down: 'def' },
  { name: 'Quiet',   up: 'spAtk', down: 'spd' },
  { name: 'Bashful', up: null,    down: null },
  { name: 'Rash',    up: 'spAtk', down: 'spDef' },
  { name: 'Calm',    up: 'spDef', down: 'atk' },
  { name: 'Gentle',  up: 'spDef', down: 'def' },
  { name: 'Sassy',   up: 'spDef', down: 'spd' },
  { name: 'Careful', up: 'spDef', down: 'spAtk' },
  { name: 'Quirky',  up: null,    down: null }
];

export const HEALING_HELD_ITEM_IDS = new Set([
  200, // Leftovers (0x00C8)
  219  // Shell Bell (0x00DB)
]);

export function isAllowedHeldItemHeal(prev, mon) {
  const prevItem = prev?.heldItem || 0;
  const curItem = mon?.heldItem || 0;
  // Held item consumido durante a batalha (ex.: Sitrus Berry, Oran Berry, Berry Juice, Figy Berry...)
  if (prevItem > 0 && curItem === 0) return true;
  // Itens de cura passiva mantidos (Leftovers, Shell Bell)
  if (HEALING_HELD_ITEM_IDS.has(curItem) || HEALING_HELD_ITEM_IDS.has(prevItem)) return true;
  return false;
}

export function isPartyWiped(party) {
  return Array.isArray(party) && party.length > 0 && party.every((m) => Number(m?.hp) === 0);
}

export class Gen3MemoryMonitor {
  constructor(bridge, gameVersion = 'emerald') {
    this.bridge = bridge;
    this.gameVersion = gameVersion;
    this.offsets = GEN3_OFFSETS[gameVersion] || GEN3_OFFSETS.emerald;

    this.knownPids = new Map();
    this.lastBattleState = false;
    this.hadLivingPartyInBattle = false;
    this.battleDefeatTriggered = false;
    this.lastPartyHpSnapshot = [];
    this.pendingReleasePids = new Set();
    this.pcScanCounter = 0;
    this.romCatalog = null;
    this._lastPoseCoords = null;
    this._lastAuditRouteId = null;
    this.injectedPartnerPids = new Set();
    this.slNetCoopBattleActive = false;
    this.appliedInitialSetDefault = false;
    this.isRomHack = false;
    this.isQuetzal = false;
    this._quetzalPartyLoc = null;
    this._quetzalSbPtrs = null;
    this._resolvedSbPtrs = null;
    this._nextSbPtrScanAt = 0;
    this._decBuf = new Uint8Array(48);
    this._decView = new DataView(this._decBuf.buffer);
  }

  setGameVersion(version) {
    this.gameVersion = version;
    this.offsets = GEN3_OFFSETS[version] || GEN3_OFFSETS.emerald;
    this._resolvedSbPtrs = null;
    this._nextSbPtrScanAt = 0;
  }

  setRomCatalog(catalog) {
    this.romCatalog = catalog || null;
    this.isQuetzal = Boolean(catalog?.header?.isQuetzal);
    this.isRomHack = Boolean(catalog?.header?.isRomHack || this.isQuetzal);
    this._quetzalPartyLoc = null;
    this._quetzalSbPtrs = null;
  }

  setInjectedPartnerPids(pids = []) {
    this.injectedPartnerPids = new Set(Array.from(pids || []).map((p) => (Number(p) || 0) >>> 0).filter(Boolean));
  }

  setSlNetCoopBattleActive(active) {
    this.slNetCoopBattleActive = Boolean(active);
  }

  resetTracking() {
    this.knownPids.clear();
    this.lastBattleState = false;
    this.hadLivingPartyInBattle = false;
    this.battleDefeatTriggered = false;
    this.lastPartyHpSnapshot = [];
    this.pendingReleasePids.clear();
    this.injectedPartnerPids.clear();
    this.slNetCoopBattleActive = false;
    this._lastPoseCoords = null;
    this._lastAuditRouteId = null;
    this.appliedInitialSetDefault = false;
    this._quetzalPartyLoc = null;
    this._quetzalSbPtrs = null;
    this._resolvedSbPtrs = null;
    this._nextSbPtrScanAt = 0;
  }

  readU32(addr) {
    const b = this.bridge.readBytes(addr, 4);
    if (!b || b.length < 4) return 0;
    return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
  }

  readU8(addr) {
    const b = this.bridge.readBytes(addr, 1);
    return b ? b[0] : 0;
  }

  resolveSaveBlockPtrs() {
    if (!this.bridge.isReady()) return null;
    const isEwramPtr = (p) => p >= 0x02000000 && p <= 0x0203F800 && (p & 3) === 0;

    const primarySb1 = this.readU32(this.offsets.saveBlock1Ptr);
    const primarySb2 = this.readU32(this.offsets.saveBlock2Ptr);
    const primaryStorage = this.readU32(this.offsets.pokemonStoragePtr);
    if (isEwramPtr(primarySb1) || isEwramPtr(primarySb2) || isEwramPtr(primaryStorage)) {
      return {
        sb1Addr: isEwramPtr(primarySb1) ? primarySb1 : 0,
        sb2Addr: isEwramPtr(primarySb2) ? primarySb2 : 0,
        storageAddr: isEwramPtr(primaryStorage) ? primaryStorage : 0
      };
    }

    if (this._resolvedSbPtrs) {
      const sb1Addr = this.readU32(this._resolvedSbPtrs.sb1PtrAddr);
      const sb2Addr = this.readU32(this._resolvedSbPtrs.sb2PtrAddr);
      const storageAddr = this.readU32(this._resolvedSbPtrs.sb2PtrAddr + 4);
      if (isEwramPtr(sb1Addr)) {
        return {
          sb1Addr,
          sb2Addr: isEwramPtr(sb2Addr) ? sb2Addr : 0,
          storageAddr: isEwramPtr(storageAddr) ? storageAddr : 0
        };
      }
      this._resolvedSbPtrs = null;
    }

    const altCandidates =
      this.gameVersion === 'firered_slnet'
        ? [
            { sb1PtrAddr: 0x03006F94, sb2PtrAddr: 0x03006F98 },
            { sb1PtrAddr: 0x03006E58, sb2PtrAddr: 0x03006E5C }
          ]
        : [];
    for (const cand of altCandidates) {
      const sb1 = this.readU32(cand.sb1PtrAddr);
      const sb2 = this.readU32(cand.sb2PtrAddr);
      const storage = this.readU32(cand.sb2PtrAddr + 4);
      if (
        isEwramPtr(sb1) &&
        isEwramPtr(sb2) &&
        isEwramPtr(storage) &&
        sb1 !== sb2 &&
        sb1 !== storage &&
        sb2 !== storage
      ) {
        this._resolvedSbPtrs = cand;
        return { sb1Addr: sb1, sb2Addr: sb2, storageAddr: storage };
      }
    }

    const now = Date.now();
    if (now < this._nextSbPtrScanAt) return null;
    this._nextSbPtrScanAt = now + 400;

    const iwram = this.bridge.readBytes(0x03004000, 0x4000);
    if (!iwram || iwram.length < 0x4000) return null;
    const dv = new DataView(iwram.buffer, iwram.byteOffset, iwram.byteLength);
    for (let off = 0; off <= iwram.length - 12; off += 4) {
      const sb1 = dv.getUint32(off, true);
      if (!isEwramPtr(sb1)) continue;
      const sb2 = dv.getUint32(off + 4, true);
      const storage = dv.getUint32(off + 8, true);
      if (!isEwramPtr(sb2) || !isEwramPtr(storage)) continue;
      if (
        Math.abs(sb1 - sb2) < 0x0e00 ||
        Math.abs(sb1 - storage) < 0x0e00 ||
        Math.abs(sb2 - storage) < 0x0e00
      ) {
        continue;
      }
      const battleOpt = this.readU8(sb2 + this.offsets.optionsBattleOffset);
      if ((battleOpt & 0xF0) !== 0) continue;
      this._resolvedSbPtrs = {
        sb1PtrAddr: 0x03004000 + off,
        sb2PtrAddr: 0x03004000 + off + 4
      };
      return { sb1Addr: sb1, sb2Addr: sb2, storageAddr: storage };
    }
    return null;
  }

  parsePokemonStruct(bytes, slotAddress = 0) {
    if (!bytes || bytes.length < 80) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    const pid = view.getUint32(0x00, true);
    const otId = view.getUint32(0x04, true);
    if (pid === 0 && otId === 0) return null;

    const miscFlags = bytes[0x13];
    const isBadEgg = (miscFlags & 0x01) !== 0;
    const hasSpecies = (miscFlags & 0x02) !== 0;
    if (isBadEgg || !hasSpecies) return null;

    const storedChecksum = view.getUint16(0x1C, true);
    const nicknameBytes = bytes.subarray(0x08, 0x12);
    const nickname = decodeGbaString(nicknameBytes);

    const key = (pid ^ otId) >>> 0;
    const decrypted = this._decBuf;
    const decView = this._decView;

    for (let i = 0; i < 48; i += 4) {
      const encWord = view.getUint32(0x20 + i, true);
      decView.setUint32(i, (encWord ^ key) >>> 0, true);
    }

    // Validação matemática do checksum oficial da estrutura de 48 bytes da Gen 3
    let computedChecksum = 0;
    for (let i = 0; i < 48; i += 2) {
      computedChecksum = (computedChecksum + decView.getUint16(i, true)) & 0xFFFF;
    }
    if (computedChecksum !== storedChecksum) return null;

    const order = SUBSTRUCTURE_ORDERS[pid % 24];
    const growthIndex = order.indexOf('G') * 12;
    const evIndex = order.indexOf('E') * 12;
    const miscIndex = order.indexOf('M') * 12;

    const internalSpeciesId = decView.getUint16(growthIndex + 0x00, true);
    const heldItem = decView.getUint16(growthIndex + 0x02, true);
    const exp = decView.getUint32(growthIndex + 0x04, true);
    const friendship = decrypted[growthIndex + 0x09];
    const speciesId = this.romCatalog?.internalToNational
      ? this.romCatalog.internalToNational(internalSpeciesId)
      : internalToNationalSpeciesId(internalSpeciesId);
    if (!speciesId) return null;

    // Ignora ovos ainda não chocados
    const ivEggAbility = decView.getUint32(miscIndex + 0x04, true);
    const isEgg = ((ivEggAbility >>> 30) & 0x01) === 1;
    if (isEgg) return null;

    const metLocation = decrypted[miscIndex + 0x01];

    const evs = {
      hp: decrypted[evIndex + 0x00],
      atk: decrypted[evIndex + 0x01],
      def: decrypted[evIndex + 0x02],
      spd: decrypted[evIndex + 0x03],
      spAtk: decrypted[evIndex + 0x04],
      spDef: decrypted[evIndex + 0x05]
    };
    const evTotal = evs.hp + evs.atk + evs.def + evs.spAtk + evs.spDef + evs.spd;

    const ivs = {
      hp: (ivEggAbility >>> 0) & 31,
      atk: (ivEggAbility >>> 5) & 31,
      def: (ivEggAbility >>> 10) & 31,
      spd: (ivEggAbility >>> 15) & 31,
      spAtk: (ivEggAbility >>> 20) & 31,
      spDef: (ivEggAbility >>> 25) & 31
    };
    const ivTotal = ivs.hp + ivs.atk + ivs.def + ivs.spAtk + ivs.spDef + ivs.spd;
    const abilitySlot = (ivEggAbility >>> 31) & 1;

    const natureId = pid % 25;
    const nature = GEN3_NATURES[natureId] || GEN3_NATURES[0];

    let level = 1;
    let hp = 1;
    let maxHp = 1;
    let statusCondition = 0;
    let stats = null;

    if (bytes.length >= 100) {
      statusCondition = view.getUint32(0x50, true);
      level = bytes[0x54];
      hp = view.getUint16(0x56, true);
      maxHp = view.getUint16(0x58, true);
      stats = {
        hp,
        maxHp,
        atk: view.getUint16(0x5A, true),
        def: view.getUint16(0x5C, true),
        spd: view.getUint16(0x5E, true),
        spAtk: view.getUint16(0x60, true),
        spDef: view.getUint16(0x62, true)
      };
    }

    const speciesName = this.romCatalog
      ? this.romCatalog.getSpeciesName(speciesId)
      : getSpeciesName(speciesId);

    return {
      pid,
      otId,
      slotAddress,
      internalSpeciesId,
      heldItem,
      exp,
      friendship,
      speciesId,
      speciesName,
      nickname,
      routeId: metLocation,
      level,
      hp,
      maxHp,
      statusCondition,
      evs,
      evTotal,
      ivs,
      ivTotal,
      stats,
      natureId,
      nature,
      abilitySlot
    };
  }

  /**
   * Decodifica a estrutura de Pokémon da equipe do Pokémon Quetzal (104 bytes, sem criptografia).
   * Suporta todas as espécies Gen 1–9 (incluindo saves com Randomizer interno do Quetzal, ex.: Dreepy #885).
   */
  parseQuetzalPokemonStruct(bytes, slotAddress = 0) {
    if (!bytes || bytes.length < QUETZAL_OFFSETS.partySlotSize) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    const rawPid = view.getUint32(0x00, true);
    const otId = view.getUint32(0x04, true);
    if (rawPid === 0 && otId === 0) return null;

    const miscFlags = bytes[0x13];
    const isBadEgg = (miscFlags & 0x01) !== 0;
    const hasSpecies = (miscFlags & 0x02) !== 0;
    if (isBadEgg || !hasSpecies) return null;

    const rawSpeciesId = view.getUint16(0x28, true);
    if (rawSpeciesId < 1 || rawSpeciesId > 2047) return null;

    const level = bytes[0x58];
    if (level < 1 || level > 100) return null;
    if (bytes[0x59] !== 0xff) return null;

    const move1 = view.getUint16(0x34, true);
    if (move1 < 1 || move1 > 1000) return null;

    const hp = view.getUint16(0x23, true);
    const maxHp = view.getUint16(0x5a, true);
    if (maxHp < 1 || maxHp > 999 || hp > maxHp) return null;

    for (let off = 0x5c; off <= 0x64; off += 2) {
      const stat = view.getUint16(off, true);
      if (stat < 1 || stat > 999) return null;
    }

    // No Quetzal, o PID codifica apenas natureza/gênero/shiny (ex.: 225+nat), podendo repetir entre Pokémon.
    // Combinamos PID + IVs (30 bits imutáveis em 0x50) + OT ID para identidade única que sobrevive a evoluções e apelidos.
    const ivData = view.getUint32(0x50, true);
    const pid =
      rawPid < 0x10000
        ? (((Math.imul(ivData ^ 0x85ebca6b, 0x9e3779b1) ^ Math.imul(rawPid + 1, 0xc2b2ae35) ^ otId) >>> 0) || 1)
        : rawPid;

    const heldItem = view.getUint16(0x2a, true);
    const statusCondition = bytes[0x57];
    const nickname = decodeGbaString(bytes.subarray(0x08, 0x12)).trim();
    const speciesId = getQuetzalNationalId(rawSpeciesId);

    let speciesName =
      getQuetzalSpeciesName(rawSpeciesId) ||
      (this.romCatalog ? this.romCatalog.getSpeciesName(speciesId) : getSpeciesName(speciesId));

    // Se ainda não houver nome conhecido, usa o apelido caso pareça nome padrão da espécie
    if ((!speciesName || speciesName.startsWith('Pokémon #')) && nickname && /^[A-Za-z0-9\s.'♂♀-]+$/.test(nickname)) {
      speciesName = nickname
        .toLowerCase()
        .replace(/(^|[\s\-.'])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase());
    }

    return {
      pid,
      rawPid,
      otId,
      slotAddress,
      internalSpeciesId: rawSpeciesId,
      heldItem,
      speciesId,
      speciesName: speciesName || `Pokémon #${rawSpeciesId}`,
      nickname,
      // Quetzal não guarda metLocation na estrutura compacta de 104 bytes; resolvido via rota atual no tick()
      routeId: null,
      level,
      hp,
      maxHp,
      statusCondition,
      isQuetzalStruct: true
    };
  }

  _tryReadQuetzalPartyAt(partyCountAddr, partyBaseAddr) {
    const rawCount = this.readU8(partyCountAddr);
    if (rawCount < 1 || rawCount > 6) return null;
    const slotSize = QUETZAL_OFFSETS.partySlotSize;
    const rawBuf = this.bridge.readBytes(partyBaseAddr, rawCount * slotSize);
    if (!rawBuf || rawBuf.length < rawCount * slotSize) return null;

    const party = [];
    for (let i = 0; i < rawCount; i++) {
      const slice = rawBuf.subarray(i * slotSize, (i + 1) * slotSize);
      const mon = this.parseQuetzalPokemonStruct(slice, partyBaseAddr + i * slotSize);
      if (!mon) return null;
      party.push(mon);
    }
    return party;
  }

  /**
   * Localiza gPlayerParty do Pokémon Quetzal na EWRAM.
   * Testa o endereço padrão (0x020235B8) e faz varredura dinâmica na EWRAM (256 KB) caso a versão
   * do Quetzal tenha deslocado os símbolos, filtrando pelo Trainer ID para nunca ler gEnemyParty.
   */
  readQuetzalParty() {
    // 1) Cache já validado
    if (this._quetzalPartyLoc) {
      const cached = this._tryReadQuetzalPartyAt(
        this._quetzalPartyLoc.partyCount,
        this._quetzalPartyLoc.partyBase
      );
      if (cached && cached.length > 0) return cached;
      // Se count === 0 (tela título/vazio), apenas retorna vazio mantendo o cache
      if (this.readU8(this._quetzalPartyLoc.partyCount) === 0) return [];
      this._quetzalPartyLoc = null;
    }

    // 2) Endereço padrão confirmado do Pokémon Quetzal (0x020235B5 / 0x020235B8)
    for (const countAddr of [QUETZAL_OFFSETS.partyCount, QUETZAL_OFFSETS.partyBase - 4]) {
      const direct = this._tryReadQuetzalPartyAt(countAddr, QUETZAL_OFFSETS.partyBase);
      if (direct && direct.length > 0) {
        this._quetzalPartyLoc = { partyCount: countAddr, partyBase: QUETZAL_OFFSETS.partyBase };
        return direct;
      }
    }

    // 3) Varredura dinâmica na EWRAM (256 KB) para versões diferentes do Quetzal
    const ewram = this.bridge.readBytes(0x02000000, 0x40000);
    if (!ewram || ewram.length < 0x40000) return [];

    const trainerId = this.readPlayerTrainerId();
    const slotSize = QUETZAL_OFFSETS.partySlotSize;
    const maxOff = ewram.length - slotSize * 6;
    let bestFallback = null;

    for (let off = 4; off <= maxOff; off += 4) {
      // Pré-filtro O(1): flags hasSpecies=1/isBadEgg=0, byte mail 0x59 === 0xFF e nível 1..100
      if ((ewram[off + 0x13] & 0x03) !== 0x02) continue;
      if (ewram[off + 0x59] !== 0xff) continue;
      const lvl = ewram[off + 0x58];
      if (lvl < 1 || lvl > 100) continue;

      const slot0 = this.parseQuetzalPokemonStruct(ewram.subarray(off, off + slotSize), 0x02000000 + off);
      if (!slot0 || !slot0.nickname) continue;

      // Procura o byte de contagem (1..6) imediatamente antes do slot 0 (-3, -4, -2 ou -1)
      let matchedCountOff = -1;
      let matchedParty = null;
      for (const delta of [-3, -4, -2, -1]) {
        const cnt = ewram[off + delta];
        if (cnt < 1 || cnt > 6) continue;
        const party = [slot0];
        let allValid = true;
        for (let i = 1; i < cnt; i++) {
          const sOff = off + i * slotSize;
          const m = this.parseQuetzalPokemonStruct(ewram.subarray(sOff, sOff + slotSize), 0x02000000 + sOff);
          if (!m) {
            allValid = false;
            break;
          }
          party.push(m);
        }
        if (!allValid) continue;
        // Se count < 6, o próximo slot precisa estar vazio (PID+OT == 0)
        if (cnt < 6) {
          const nextOff = off + cnt * slotSize;
          const nextPid =
            (ewram[nextOff] | (ewram[nextOff + 1] << 8) | (ewram[nextOff + 2] << 16) | (ewram[nextOff + 3] << 24)) >>> 0;
          if (nextPid !== 0) continue;
        }
        matchedCountOff = off + delta;
        matchedParty = party;
        break;
      }

      if (!matchedParty) continue;

      // Match exato de Trainer ID garante que é gPlayerParty e nunca gEnemyParty
      if (trainerId !== 0 && slot0.otId === trainerId) {
        this._quetzalPartyLoc = {
          partyCount: 0x02000000 + matchedCountOff,
          partyBase: 0x02000000 + off
        };
        return matchedParty;
      }
      if (!bestFallback) {
        bestFallback = {
          loc: { partyCount: 0x02000000 + matchedCountOff, partyBase: 0x02000000 + off },
          party: matchedParty
        };
      }
    }

    if (bestFallback) {
      this._quetzalPartyLoc = bestFallback.loc;
      return bestFallback.party;
    }

    return [];
  }

  readParty() {
    if (this.isQuetzal) {
      return this.readQuetzalParty();
    }

    const rawCount = this.readU8(this.offsets.partyCount);
    const party = [];
    if (rawCount >= 1 && rawCount <= 6) {
      for (let i = 0; i < rawCount; i++) {
        const addr = this.offsets.partyBase + i * 100;
        const raw = this.bridge.readBytes(addr, 100);
        const mon = this.parsePokemonStruct(raw, addr);
        if (mon) {
          party.push(mon);
        }
      }
    }

    // Fallback automático para forks baseados no Pokémon Quetzal mesmo com nome de arquivo customizado
    if (party.length === 0 && this.isRomHack) {
      const qParty = this.readQuetzalParty();
      if (qParty.length > 0) {
        this.isQuetzal = true;
        return qParty;
      }
    }

    return party;
  }

  /**
   * Lê os Pokémon armazenados no PC (PokemonStorage: 14 Boxes x 30 slots x 80 bytes).
   * Necessário para detectar capturas quando a equipe já está cheia (6 Pokémon).
   */
  readPcBoxes() {
    if (this.isQuetzal) return [];

    const storagePtr = this.resolveSaveBlockPtrs()?.storageAddr || this.readU32(this.offsets.pokemonStoragePtr);
    if (storagePtr < 0x02000000 || storagePtr > 0x0203F000) return [];

    // Em Gen 3 (Emerald / FireRed), offset 0x00 é currentBox (4 bytes) e 0x04 inicia Box 1
    const totalSlots = 14 * 30;
    const totalBytes = totalSlots * 80;
    const rawStorage = this.bridge.readBytes(storagePtr + 4, totalBytes);
    if (!rawStorage || rawStorage.length < totalBytes) return [];

    const boxed = [];
    for (let i = 0; i < totalSlots; i++) {
      const off = i * 80;
      // Pré-filtro rápido O(1): ignora slots vazios sem alocar DataView/subarray
      if ((rawStorage[off + 0x13] & 0x03) !== 0x02) continue;
      const slice = rawStorage.subarray(off, off + 80);
      const mon = this.parsePokemonStruct(slice, storagePtr + 4 + off);
      if (mon) {
        boxed.push(mon);
      }
    }
    return boxed;
  }

  /**
   * Localiza gSaveBlock1Ptr e gSaveBlock2Ptr do Pokémon Quetzal na IWRAM (32 KB),
   * onde o par (sb1, sb2, storage) pode ficar fora do offset vanilla 0x03005D8C (ex.: 0x030052CC).
   * No Quetzal, coordenadas e mapa ficam em SaveBlock1 + 0x470 (posX, posY, mapGroup, mapNum).
   */
  resolveQuetzalSaveBlocks() {
    const isValidPtr = (p) => p >= 0x02000000 && p <= 0x0203F800 && (p & 3) === 0;
    const checkPair = (sb1, sb2) => {
      if (!isValidPtr(sb1) || !isValidPtr(sb2) || sb1 === sb2) return false;
      const sb1Head = this.bridge.readBytes(sb1 + 0x470, 6);
      const sb2Head = this.bridge.readBytes(sb2, 0x18);
      if (!sb1Head || sb1Head.length < 6 || !sb2Head || sb2Head.length < 0x18) return false;
      const posX = sb1Head[0] | (sb1Head[1] << 8);
      const posY = sb1Head[2] | (sb1Head[3] << 8);
      const mapGroup = sb1Head[4];
      const mapNum = sb1Head[5];
      if (posX >= 512 || posY >= 512 || mapGroup > 45 || mapNum > 140) return false;
      const mins = sb2Head[0x14];
      const secs = sb2Head[0x15];
      const frames = sb2Head[0x16];
      if (mins > 59 || secs > 59 || frames > 59) return false;
      return true;
    };

    if (this._quetzalSbPtrs) {
      const sb1 = this.readU32(this._quetzalSbPtrs.sb1PtrAddr);
      const sb2 = this.readU32(this._quetzalSbPtrs.sb2PtrAddr);
      if (checkPair(sb1, sb2)) {
        return { sb1Addr: sb1, sb2Addr: sb2 };
      }
      this._quetzalSbPtrs = null;
    }

    // Tenta offset conhecido do Quetzal (0x030052CC) e fallback vanilla (0x03005D8C)
    for (const baseAddr of [0x030052CC, this.offsets.saveBlock1Ptr]) {
      const sb1 = this.readU32(baseAddr);
      const sb2 = this.readU32(baseAddr + 4);
      if (checkPair(sb1, sb2)) {
        this._quetzalSbPtrs = { sb1PtrAddr: baseAddr, sb2PtrAddr: baseAddr + 4 };
        return { sb1Addr: sb1, sb2Addr: sb2 };
      }
    }

    // Varredura rápida na IWRAM (32 KB) pelo trio (sb1Ptr, sb2Ptr, storagePtr)
    const iwram = this.bridge.readBytes(0x03000000, 0x8000);
    if (iwram && iwram.length >= 0x8000) {
      const dv = new DataView(iwram.buffer, iwram.byteOffset, iwram.byteLength);
      for (let off = 0; off <= 0x8000 - 12; off += 4) {
        const sb1 = dv.getUint32(off, true);
        if (!isValidPtr(sb1)) continue;
        const sb2 = dv.getUint32(off + 4, true);
        if (!isValidPtr(sb2) || sb1 === sb2) continue;
        const storage = dv.getUint32(off + 8, true);
        if (!isValidPtr(storage) || storage === sb1 || storage === sb2) continue;
        if (checkPair(sb1, sb2)) {
          this._quetzalSbPtrs = {
            sb1PtrAddr: 0x03000000 + off,
            sb2PtrAddr: 0x03000000 + off + 4
          };
          return { sb1Addr: sb1, sb2Addr: sb2 };
        }
      }
    }

    return null;
  }

  readCurrentRouteId() {
    if (this.isQuetzal) {
      const ptrs = this.resolveQuetzalSaveBlocks();
      if (!ptrs) return null;
      const loc = this.bridge.readBytes(ptrs.sb1Addr + 0x474, 2);
      if (!loc || loc.length < 2) return null;
      return mapCoordsToRouteId(this.gameVersion, loc[0], loc[1]);
    }

    const ptrs = this.resolveSaveBlockPtrs();
    if (!ptrs || !ptrs.sb1Addr) return null;
    const sb1Addr = ptrs.sb1Addr;
    if (sb1Addr < 0x02000000 || sb1Addr > 0x0203F800) return null;

    const loc = this.bridge.readBytes(sb1Addr + 0x04, 2);
    if (!loc || loc.length < 2) return null;
    if (loc[0] > 45 || loc[1] > 140) return null;

    const routeGameVersion = this.gameVersion === 'firered_slnet' ? 'firered' : this.gameVersion;
    return mapCoordsToRouteId(routeGameVersion, loc[0], loc[1]);
  }

  /**
   * Lê a pose em tempo real do jogador no mapa (coordenadas X/Y, mapa, direção, gênero e batalha)
   * para sincronização do avatar Co-op em dupla a ~20Hz.
   */
  readPlayerPose() {
    if (!this.bridge.isReady()) return null;

    let sb1Addr = 0;
    let sb2Addr = 0;
    let coordOffset = 0;
    if (this.isQuetzal) {
      const ptrs = this.resolveQuetzalSaveBlocks();
      if (!ptrs) return null;
      sb1Addr = ptrs.sb1Addr;
      sb2Addr = ptrs.sb2Addr;
      coordOffset = 0x470;
    } else {
      const ptrs = this.resolveSaveBlockPtrs();
      if (!ptrs || !ptrs.sb1Addr) return null;
      sb1Addr = ptrs.sb1Addr;
      sb2Addr = ptrs.sb2Addr;
    }
    if (sb1Addr < 0x02000000 || sb1Addr > 0x0203F800) return null;

    const header = this.bridge.readBytes(sb1Addr + coordOffset, 6);
    if (!header || header.length < 6) return null;

    let x = ((header[0x00] | (header[0x01] << 8)) << 16) >> 16;
    let y = ((header[0x02] | (header[0x03] << 8)) << 16) >> 16;
    const mapGroup = header[0x04];
    const mapNum = header[0x05];

    if (mapGroup > 45 || mapNum > 140 || x < -10 || y < -10 || x > 512 || y > 512) {
      return null;
    }

    let facing = 'down';
    let moving = false;
    let objActive = false;

    if (!this.isQuetzal && this.offsets.objectEventsBase) {
      const obj = this.bridge.readBytes(this.offsets.objectEventsBase, 0x20);
      if (obj && obj.length >= 0x19) {
        objActive = (obj[0] & 0x01) !== 0;
        if (objActive) {
          const curX = (((obj[0x10] | (obj[0x11] << 8)) << 16) >> 16) - 7;
          const curY = (((obj[0x12] | (obj[0x13] << 8)) << 16) >> 16) - 7;
          if (curX >= 0 && curY >= 0 && curX <= 512 && curY <= 512) {
            x = curX;
            y = curY;
          }
          const dirCode = obj[0x18] & 0x0f;
          if (dirCode === 1) facing = 'down';
          else if (dirCode === 2) facing = 'up';
          else if (dirCode === 3) facing = 'left';
          else if (dirCode === 4) facing = 'right';
          moving = (obj[0] & 0x02) !== 0;
        }
      }
    }

    // Na tela inicial / intro do Prof. Oak, SaveBlock1 fica zerado (0:0, X:0 Y:0) e o avatar ainda não está ativo
    if (!this.isQuetzal && mapGroup === 0 && mapNum === 0 && x === 0 && y === 0 && !objActive) {
      return null;
    }

    if (this._lastPoseCoords) {
      const dx = x - this._lastPoseCoords.x;
      const dy = y - this._lastPoseCoords.y;
      if (dx !== 0 || dy !== 0) {
        moving = true;
        if (Math.abs(dx) >= Math.abs(dy)) {
          facing = dx > 0 ? 'right' : 'left';
        } else {
          facing = dy > 0 ? 'down' : 'up';
        }
      }
    }
    this._lastPoseCoords = { x, y, mapGroup, mapNum };

    let gender = 0;
    if (sb2Addr >= 0x02000000 && sb2Addr <= 0x0203F800) {
      const g = this.readU8(sb2Addr + 0x08);
      if (g <= 1) gender = g;
    }

    const inBattle = this.isQuetzal ? false : this.isInActiveBattle();
    const routeGameVersion = this.gameVersion === 'firered_slnet' ? 'firered' : this.gameVersion;
    const routeId = mapCoordsToRouteId(routeGameVersion, mapGroup, mapNum);

    return {
      mapGroup,
      mapNum,
      routeId,
      x,
      y,
      facing,
      moving,
      gender,
      inBattle
    };
  }

  /**
   * Lê o bloco completo de flags da SaveBlock1 (288 bytes = 2304 bits: itens no chão, escondidos, treinadores, insígnias).
   */
  readSaveFlagsBlock() {
    if (!this.bridge.isReady() || this.isQuetzal) return null;
    const ptrs = this.resolveSaveBlockPtrs();
    if (!ptrs || !ptrs.sb1Addr) return null;
    const raw = this.bridge.readBytes(ptrs.sb1Addr + this.offsets.flagsOffset, 288);
    if (!raw || raw.length < 288) return null;
    return raw;
  }

  /**
   * Verifica se uma flag específica da SaveBlock1 (ex.: item do chão ou item escondido) já foi marcada.
   */
  isFlagSet(flagId, cachedFlagsBlock = null) {
    const id = Number(flagId);
    if (!Number.isInteger(id) || id < 0 || id >= 2304) return false;
    const flags = cachedFlagsBlock || this.readSaveFlagsBlock();
    if (!flags) return false;
    const byteIdx = id >> 3;
    const bitMask = 1 << (id & 7);
    if (byteIdx >= flags.length) return false;
    return (flags[byteIdx] & bitMask) !== 0;
  }

  /**
   * Lê o bloco completo de variáveis de evento da SaveBlock1 (256 u16 = 512 bytes, VARS_START = 0x4000).
   */
  readSaveVarsBlock() {
    if (!this.bridge.isReady() || this.isQuetzal || !this.offsets.varsOffset) return null;
    const ptrs = this.resolveSaveBlockPtrs();
    if (!ptrs || !ptrs.sb1Addr) return null;
    const raw = this.bridge.readBytes(ptrs.sb1Addr + this.offsets.varsOffset, 512);
    if (!raw || raw.length < 512) return null;
    return raw;
  }

  /**
   * Lê uma variável de evento específica (ex.: 0x4058 VAR_MAP_SCENE_PALLET_TOWN_RIVALS_HOUSE).
   */
  getVar(varId, cachedVarsBlock = null) {
    const id = Number(varId);
    if (!Number.isInteger(id) || id < 0x4000 || id >= 0x4100) return 0;
    const vars = cachedVarsBlock || this.readSaveVarsBlock();
    if (!vars) return 0;
    const off = (id - 0x4000) * 2;
    if (off + 1 >= vars.length) return 0;
    return vars[off] | (vars[off + 1] << 8);
  }

  /**
   * Lê a contagem de insígnias de ginásio (0..8) a partir das Event Flags da SaveBlock1.
   */
  readBadgeCount() {
    if (this.isQuetzal) {
      const ptrs = this.resolveQuetzalSaveBlocks();
      if (!ptrs) return 0;
      const raw = this.bridge.readBytes(ptrs.sb1Addr + QUETZAL_OFFSETS.badgeOffsetInSb1, 2);
      if (!raw || raw.length < 2) return 0;
      const bits = raw[0] | (raw[1] << 8);
      const mask = (bits >>> 7) & 0xff;
      let count = 0;
      for (let i = 0; i < 8; i++) {
        if ((mask & (1 << i)) !== 0) count++;
      }
      return count;
    }

    const ptrs = this.resolveSaveBlockPtrs();
    if (!ptrs || !ptrs.sb1Addr) return 0;
    const sb1Addr = ptrs.sb1Addr;

    const startFlag = this.offsets.badgeFlagStart;
    const baseByte = this.offsets.flagsOffset + (startFlag >> 3);
    const raw = this.bridge.readBytes(sb1Addr + baseByte, 2);
    if (!raw || raw.length < 2) return 0;

    const bits = raw[0] | (raw[1] << 8);
    const shift = startFlag & 7;
    const mask = (bits >>> shift) & 0xff;
    let count = 0;
    for (let i = 0; i < 8; i++) {
      if ((mask & (1 << i)) !== 0) count++;
    }
    return count;
  }

  readPlayerTrainerId() {
    if (this.isQuetzal) {
      const ptrs = this.resolveQuetzalSaveBlocks();
      if (!ptrs) return 0;
      return this.readU32(ptrs.sb2Addr + 0x0A);
    }
    const ptrs = this.resolveSaveBlockPtrs();
    if (!ptrs || ptrs.sb2Addr < 0x02000000 || ptrs.sb2Addr > 0x0203F800) return 0;
    return this.readU32(ptrs.sb2Addr + 0x0A);
  }

  /**
   * Lê os slots brutos de 100 bytes da Party atual (para formar Batalhas em Dupla Co-op).
   */
  readRawParty() {
    if (!this.bridge.isReady()) return { count: 0, trainerId: 0, slots: [] };
    const rawCount = this.readU8(this.offsets.partyCount);
    if (rawCount === 0 || rawCount > GEN3_MAX_PARTY) {
      return { count: 0, trainerId: this.readPlayerTrainerId(), slots: [] };
    }

    const slots = [];
    for (let i = 0; i < rawCount; i++) {
      const addr = this.offsets.partyBase + i * GEN3_PARTY_SLOT_SIZE;
      const raw = this.bridge.readBytes(addr, GEN3_PARTY_SLOT_SIZE);
      if (!raw || raw.length < GEN3_PARTY_SLOT_SIZE) continue;
      const copy = new Uint8Array(raw);
      const parsed = this.parsePokemonStruct(copy, addr);
      if (!parsed) continue;
      slots.push({
        originalIndex: i,
        pid: parsed.pid,
        otId: parsed.otId,
        speciesId: parsed.speciesId,
        speciesName: parsed.speciesName,
        nickname: parsed.nickname,
        level: parsed.level,
        hp: parsed.hp,
        maxHp: parsed.maxHp,
        rawBytes: copy,
        rawBase64: bytesToBase64(copy)
      });
    }

    return {
      count: slots.length,
      trainerId: this.readPlayerTrainerId(),
      slots
    };
  }

  /**
   * Escreve uma Party completa (até 6 slots x 100 bytes) e atualiza gPlayerPartyCount na EWRAM.
   */
  writeRawParty(partyBytes600, count) {
    if (!this.bridge.isReady()) return false;
    const safeCount = Math.max(1, Math.min(GEN3_MAX_PARTY, Number(count) || 0));
    if (!partyBytes600 || partyBytes600.length < safeCount * GEN3_PARTY_SLOT_SIZE) return false;

    const fullBuf = new Uint8Array(GEN3_MAX_PARTY * GEN3_PARTY_SLOT_SIZE);
    fullBuf.set(partyBytes600.subarray(0, Math.min(fullBuf.length, partyBytes600.length)), 0);
    this.bridge.writeBytes(this.offsets.partyBase, fullBuf);
    this.bridge.writeBytes(this.offsets.partyCount, new Uint8Array([safeCount]));
    return true;
  }

  /**
   * Aplica no emulador do Parceiro os Pokémon atualizados pós-batalha (EXP, HP, nível, golpes, status).
   */
  applyPartnerBattleUpdates(partnerUpdates = []) {
    if (!this.bridge.isReady() || !Array.isArray(partnerUpdates) || partnerUpdates.length === 0) {
      return 0;
    }
    const rawCount = this.readU8(this.offsets.partyCount);
    if (rawCount === 0 || rawCount > GEN3_MAX_PARTY) return 0;

    const currentParty = this.readRawParty();
    let applied = 0;

    for (const upd of partnerUpdates) {
      const bytes = upd?.rawBytes instanceof Uint8Array
        ? upd.rawBytes
        : base64ToBytes(upd?.rawBase64 || '');
      if (!bytes || bytes.length < GEN3_PARTY_SLOT_SIZE) continue;
      // Garante integridade matemática do checksum Gen 3 antes de gravar na RAM
      const validated = this.parsePokemonStruct(bytes, 0);
      if (!validated) continue;

      let targetSlot = currentParty.slots.find((s) => s.pid === validated.pid);
      if (!targetSlot && Number.isInteger(upd.originalIndex) && upd.originalIndex >= 0 && upd.originalIndex < rawCount) {
        targetSlot = currentParty.slots.find((s) => s.originalIndex === upd.originalIndex);
      }
      if (!targetSlot) continue;

      const destAddr = this.offsets.partyBase + targetSlot.originalIndex * GEN3_PARTY_SLOT_SIZE;
      this.bridge.writeBytes(destAddr, bytes.subarray(0, GEN3_PARTY_SLOT_SIZE));
      applied++;
    }
    return applied;
  }

  /**
   * Lê as flags de treinadores derrotados e a máscara de 8 insígnias da SaveBlock1.
   */
  readStoryProgressFlags() {
    if (!this.bridge.isReady()) return null;
    const ptrs = this.resolveSaveBlockPtrs();
    if (!ptrs || !ptrs.sb1Addr) return null;
    const sb1Addr = ptrs.sb1Addr;

    const tRaw = this.bridge.readBytes(sb1Addr + this.offsets.trainerFlagsOffset, this.offsets.trainerFlagsLength);
    if (!tRaw || tRaw.length < this.offsets.trainerFlagsLength) return null;

    const startFlag = this.offsets.badgeFlagStart;
    const baseByte = this.offsets.flagsOffset + (startFlag >> 3);
    const bRaw = this.bridge.readBytes(sb1Addr + baseByte, 2);
    if (!bRaw || bRaw.length < 2) return null;

    const bits = bRaw[0] | (bRaw[1] << 8);
    const shift = startFlag & 7;
    const badgeMask = (bits >>> shift) & 0xff;

    // Ignora SaveBlock1 não inicializada / preenchida com 0xFF na tela título
    let allFF = true;
    for (let i = 0; i < tRaw.length; i++) {
      if (tRaw[i] !== 0xff) {
        allFF = false;
        break;
      }
    }
    if (allFF || (badgeMask === 0xff && tRaw.every((b) => b === 0xff))) {
      return null;
    }

    return {
      trainerFlags: new Uint8Array(tRaw),
      badgeMask
    };
  }

  /**
   * Grava flags mescladas (bitwise OR) de treinadores derrotados e insígnias na SaveBlock1.
   * Só grava fora de batalha para nunca interferir em scripts de batalha ativos.
   */
  writeStoryProgressFlags(trainerFlags, badgeMask) {
    if (!this.bridge.isReady()) return false;
    if (this.isInActiveBattle()) return false;
    const ptrs = this.resolveSaveBlockPtrs();
    if (!ptrs || !ptrs.sb1Addr) return false;
    const sb1Addr = ptrs.sb1Addr;

    const expectedLen = this.offsets.trainerFlagsLength;
    if (trainerFlags && trainerFlags.length >= expectedLen) {
      const cur = this.bridge.readBytes(sb1Addr + this.offsets.trainerFlagsOffset, expectedLen);
      if (cur && cur.length === expectedLen) {
        const merged = new Uint8Array(expectedLen);
        let dirty = false;
        for (let i = 0; i < expectedLen; i++) {
          merged[i] = (cur[i] | trainerFlags[i]) & 0xff;
          if (merged[i] !== cur[i]) dirty = true;
        }
        if (dirty) {
          this.bridge.writeBytes(sb1Addr + this.offsets.trainerFlagsOffset, merged);
        }
      }
    }

    const mask = (Number(badgeMask) || 0) & 0xff;
    if (mask > 0) {
      const startFlag = this.offsets.badgeFlagStart;
      const baseByte = this.offsets.flagsOffset + (startFlag >> 3);
      const bRaw = this.bridge.readBytes(sb1Addr + baseByte, 2);
      if (bRaw && bRaw.length >= 2) {
        const shift = startFlag & 7;
        const curBits = bRaw[0] | (bRaw[1] << 8);
        const nextBits = (curBits | (mask << shift)) & 0xffff;
        if (nextBits !== curBits) {
          this.bridge.writeBytes(sb1Addr + baseByte, new Uint8Array([nextBits & 0xff, (nextBits >>> 8) & 0xff]));
        }
      }
    }

    return true;
  }

  detectDoubleBattleTurn(trackerState) {
    if (!this.bridge.isReady()) return { detected: false, slot: -1 };
    const battleFlags = this.readU32(this.offsets.battleTypeFlags);
    if ((battleFlags & 0x0001) === 0) return { detected: false, slot: -1 };
    return detectDoubleBattleControllerTurn(
      (addr) => this.readU32(addr),
      this.gameVersion,
      trackerState,
      (addr, len) => this.bridge.readBytes(addr, len)
    );
  }

  enforceFastText() {
    if (this.isQuetzal) return false;
    const ptrs = this.resolveSaveBlockPtrs();
    const sb2Addr = ptrs?.sb2Addr || 0;
    if (sb2Addr < 0x02000000 || sb2Addr > 0x0203F800 || (sb2Addr & 3) !== 0) return false;

    const battleOpt = this.readU8(sb2Addr + this.offsets.optionsBattleOffset);
    if ((battleOpt & 0xF0) !== 0) return false;

    const textOptAddr = sb2Addr + this.offsets.optionsTextSpeedOffset;
    const currentOpt = this.readU8(textOptAddr);
    const mask = this.offsets.optionsTextSpeedMask;
    const fast = this.offsets.optionsTextSpeedFast;
    const speed = currentOpt & mask;

    if (speed <= fast && speed !== fast) {
      const patched = (currentOpt & ~mask) | fast;
      this.bridge.writeBytes(textOptAddr, new Uint8Array([patched]));
      return true;
    }
    return false;
  }

  enforceSetMode(onViolation, { enforceContinuous = true } = {}) {
    if (this.isQuetzal) return false;
    const ptrs = this.resolveSaveBlockPtrs();
    const sb2Addr = ptrs?.sb2Addr || 0;
    if (sb2Addr < 0x02000000 || sb2Addr > 0x0203F800 || (sb2Addr & 3) !== 0) return false;

    const textOpt = this.readU8(sb2Addr + this.offsets.optionsTextSpeedOffset);
    const optionsAddr = sb2Addr + this.offsets.optionsBattleOffset;
    const currentOpt = this.readU8(optionsAddr);
    if ((textOpt & this.offsets.optionsTextSpeedMask) > this.offsets.optionsTextSpeedFast || (currentOpt & 0xF0) !== 0) {
      return false;
    }

    const mask = this.offsets.optionsBattleSetMask;
    const rawPartyCount = this.readU8(this.offsets.partyCount);
    const isPreStarterBoot = rawPartyCount === 0 || rawPartyCount > 6;

    if ((currentOpt & mask) === 0) {
      if (isPreStarterBoot) {
        const patched = currentOpt | mask;
        this.bridge.writeBytes(optionsAddr, new Uint8Array([patched]));
        this.appliedInitialSetDefault = true;
        return true;
      }
      if (enforceContinuous) {
        const patched = currentOpt | mask;
        this.bridge.writeBytes(optionsAddr, new Uint8Array([patched]));
        this.appliedInitialSetDefault = true;
        if (onViolation) {
          onViolation('Tentou ativar modo SHIFT — revertido automaticamente para SET na RAM.');
        }
        return true;
      }
      if (!this.appliedInitialSetDefault) {
        const patched = currentOpt | mask;
        this.bridge.writeBytes(optionsAddr, new Uint8Array([patched]));
        this.appliedInitialSetDefault = true;
        return true;
      }
      return false;
    }

    this.appliedInitialSetDefault = true;
    return false;
  }

  injectSyncedNickname(routeId, pid, nickname) {
    const party = this.readParty();
    let target = party.find((p) => (pid && p.pid === pid) || p.routeId === routeId);
    if (!target) {
      const boxed = this.readPcBoxes();
      target = boxed.find((p) => (pid && p.pid === pid) || p.routeId === routeId);
    }
    if (!target || !target.slotAddress) return false;

    const encoded = encodeGbaString(nickname, 10);
    this.bridge.writeBytes(target.slotAddress + 0x08, encoded);
    return true;
  }

  /**
   * Libera automaticamente um Pokémon da Party (com compactação segura) ou da Box do PC.
   * Recusa alterar a Party durante combate (evita softlock de índice em batalha) e
   * recusa zerar o último Pokémon da equipe para evitar travamento no emulador.
   */
  releasePokemon(routeId, pid = null, { allowInBattle = false } = {}) {
    if (!this.bridge.isReady()) {
      return { released: false, reason: 'NOT_READY' };
    }
    if (!allowInBattle && (this.slNetCoopBattleActive || this.isInActiveBattle())) {
      return { released: false, reason: 'IN_BATTLE' };
    }

    const rawCount = this.readU8(this.offsets.partyCount);
    const party = this.readParty();
    const ownParty = party.filter((p) => !this.injectedPartnerPids.has(p.pid));
    const partyIdx = ownParty.findIndex((p) => (pid && p.pid === pid) || p.routeId === routeId);

    if (partyIdx >= 0) {
      const target = ownParty[partyIdx];
      if (rawCount <= 1 || ownParty.length <= 1) {
        return { released: false, reason: 'LAST_PARTY_MON', pokemon: target };
      }

      const slotIndex = Math.round((target.slotAddress - this.offsets.partyBase) / 100);
      if (slotIndex < 0 || slotIndex >= rawCount) {
        return { released: false, reason: 'INVALID_SLOT', pokemon: target };
      }

      for (let i = slotIndex; i < rawCount - 1; i++) {
        const nextBytes = this.bridge.readBytes(this.offsets.partyBase + (i + 1) * 100, 100);
        if (nextBytes && nextBytes.length === 100) {
          this.bridge.writeBytes(this.offsets.partyBase + i * 100, nextBytes);
        }
      }
      this.bridge.writeBytes(this.offsets.partyBase + (rawCount - 1) * 100, new Uint8Array(100));
      this.bridge.writeBytes(this.offsets.partyCount, new Uint8Array([rawCount - 1]));

      this.pendingReleasePids.delete(target.pid);
      this.knownPids.delete(target.pid);
      this.lastPartyHpSnapshot = this.lastPartyHpSnapshot.filter((p) => p.pid !== target.pid);
      return { released: true, location: 'PARTY', pokemon: target };
    }

    const boxed = this.readPcBoxes();
    const boxTarget = boxed.find((p) => (pid && p.pid === pid) || p.routeId === routeId);
    if (boxTarget && boxTarget.slotAddress) {
      this.bridge.writeBytes(boxTarget.slotAddress, new Uint8Array(80));
      this.pendingReleasePids.delete(boxTarget.pid);
      this.knownPids.delete(boxTarget.pid);
      return { released: true, location: 'PC', pokemon: boxTarget };
    }

    return { released: false, reason: 'NOT_FOUND' };
  }

  /**
   * Determina se há uma batalha ATIVA neste exato instante.
   * gBattleTypeFlags NÃO é zerado pelo jogo após o fim do combate — por isso também
   * validamos gBattleOutcome === 0 e gMain.inBattle (quando a IWRAM real está localizada).
   */
  isInActiveBattle(rawBattleFlags = null) {
    if (this.isQuetzal) return false;
    const battleFlags = rawBattleFlags !== null ? rawBattleFlags : this.readU32(this.offsets.battleTypeFlags);
    if (battleFlags === 0) return false;

    if (this.offsets.battleOutcome) {
      const outcome = this.readU8(this.offsets.battleOutcome);
      if (outcome !== 0) return false;
    }

    if (this.offsets.mainInBattle && !this.isRomHack && this.bridge?.cachedIwramBase !== null && this.bridge?.cachedIwramBase !== undefined) {
      const mainFlags = this.readU8(this.offsets.mainInBattle);
      if ((mainFlags & 0x02) === 0) return false;
    }

    return true;
  }

  auditBattleItems(party, inBattle, onViolation, { currentRouteId = null } = {}) {
    // Nunca audita curas fora de batalha (Centro Pokémon, eventos de história, Poções no mapa)
    if (!inBattle) {
      this.lastBattleState = false;
      this._lastAuditRouteId = currentRouteId;
      this.lastPartyHpSnapshot = party.map((m) => ({
        pid: m.pid,
        hp: m.hp,
        maxHp: m.maxHp || 0,
        heldItem: m.heldItem || 0
      }));
      return;
    }

    // Troca de mapa (ex.: entrar no Centro Pokémon / teleporte) reinicia a referência de HP
    const routeChanged =
      currentRouteId !== null &&
      this._lastAuditRouteId !== null &&
      currentRouteId !== this._lastAuditRouteId;

    if (this.lastBattleState && !routeChanged && this.lastPartyHpSnapshot.length > 0) {
      let revivedCount = 0;
      let fullHealedCount = 0;
      for (const mon of party) {
        const prev = this.lastPartyHpSnapshot.find((p) => p.pid === mon.pid);
        if (!prev) continue;
        if (prev.hp === 0 && mon.hp > 0) revivedCount++;
        if (mon.maxHp > 0 && prev.hp < mon.maxHp && mon.hp === mon.maxHp && (mon.hp - prev.hp) >= 1) {
          fullHealedCount++;
        }
      }

      // Centro Pokémon / cura de história cura múltiplos Pokémon para HP cheio ou revive equipe inteira
      const isCenterOrScriptedHeal = revivedCount >= 1 && fullHealedCount >= 1 || fullHealedCount >= 2;
      if (!isCenterOrScriptedHeal) {
        for (const mon of party) {
          const prev = this.lastPartyHpSnapshot.find((p) => p.pid === mon.pid);
          if (prev && prev.hp > 0 && mon.hp > prev.hp && (mon.hp - prev.hp) >= 15) {
            if (isAllowedHeldItemHeal(prev, mon)) {
              continue;
            }
            if (onViolation) {
              onViolation(
                `Possível uso de item da mochila em batalha em ${mon.nickname || mon.speciesName} (HP ${prev.hp} → ${mon.hp}). Held items são permitidos.`
              );
            }
          }
        }
      }
    }

    this.lastBattleState = true;
    this._lastAuditRouteId = currentRouteId;
    this.lastPartyHpSnapshot = party.map((m) => ({
      pid: m.pid,
      hp: m.hp,
      maxHp: m.maxHp || 0,
      heldItem: m.heldItem || 0
    }));
  }

  tick(activeRules = {}, callbacks = {}) {
    if (!this.bridge.isReady()) return null;

    if (!this.bridge?.linkCableActive) {
      this.enforceFastText();
      this.enforceSetMode(callbacks?.onViolation, {
        enforceContinuous: activeRules?.forceSetMode !== false
      });
    }

    const battleFlags = this.readU32(this.offsets.battleTypeFlags);
    const inBattle = this.isInActiveBattle(battleFlags);
    const isDoubleBattle = inBattle && (battleFlags & 0x0001) !== 0;
    const party = this.readParty();
    const currentRouteId = this.readCurrentRouteId();

    // Se a party está vazia (tela título / transição), apenas aguarda e limpa snapshots de batalha
    if (party.length === 0) {
      this.lastBattleState = false;
      this.lastPartyHpSnapshot = [];
      return { inBattle: false, isDoubleBattle: false, party: [], currentRouteId };
    }

    const localTidForSlNet = this.slNetCoopBattleActive && this.knownPids.size === 0
      ? this.readPlayerTrainerId()
      : 0;
    const isPartnerMergedMon = (mon) => {
      if (this.injectedPartnerPids.has(mon.pid)) return true;
      if (!this.slNetCoopBattleActive) return false;
      if (this.knownPids.size > 0) return !this.knownPids.has(mon.pid);
      return localTidForSlNet !== 0 && mon.otId !== localTidForSlNet;
    };
    const auditedParty = this.slNetCoopBattleActive ? party.filter((m) => !isPartnerMergedMon(m)) : party;

    if (activeRules.noItemsInBattle) {
      this.auditBattleItems(auditedParty, inBattle, callbacks.onViolation, { currentRouteId });
    } else {
      this.lastBattleState = inBattle;
      this._lastAuditRouteId = currentRouteId;
      this.lastPartyHpSnapshot = auditedParty.map((m) => ({
        pid: m.pid,
        hp: m.hp,
        maxHp: m.maxHp || 0,
        heldItem: m.heldItem || 0
      }));
    }

    const hasLivingMon = party.some((m) => Number(m?.hp) > 0);
    if (hasLivingMon) {
      this.battleDefeatTriggered = false;
      if (inBattle) {
        this.hadLivingPartyInBattle = true;
      } else {
        this.hadLivingPartyInBattle = false;
      }
    } else if (this.hadLivingPartyInBattle && !this.battleDefeatTriggered && isPartyWiped(party)) {
      this.battleDefeatTriggered = true;
      this.hadLivingPartyInBattle = false;
      if (callbacks.onBattleDefeat) {
        callbacks.onBattleDefeat({ party, currentRouteId, inBattle });
      }
    }

    // Varre o PC fora de batalha a cada 5 ticks (~3.75s) para capturar envios à Box e Releases sem pesar no combate
    this.pcScanCounter = (this.pcScanCounter + 1) % 5;
    const shouldScanPc = !inBattle && this.pcScanCounter === 0 && (party.length >= 6 || this.pendingReleasePids.size > 0);
    const boxedMons = shouldScanPc ? this.readPcBoxes() : [];

    const activePids = new Set();

    for (const mon of party) {
      // Ignora Pokémon temporários do parceiro injetados ou mesclados no SLNET Co-op 2v2
      if (isPartnerMergedMon(mon)) {
        continue;
      }
      activePids.add(mon.pid);
      const prev = this.knownPids.get(mon.pid);

      if (!prev) {
        if (mon.routeId === null || mon.routeId === undefined) {
          mon.routeId = currentRouteId !== null && currentRouteId !== undefined ? currentRouteId : 0;
        }
        this.knownPids.set(mon.pid, {
          routeId: mon.routeId,
          hp: mon.hp,
          speciesId: mon.speciesId,
          speciesName: mon.speciesName,
          nickname: mon.nickname,
          location: 'PARTY'
        });

        if (callbacks.onNewCapture) {
          callbacks.onNewCapture(mon);
        }
      } else {
        if (mon.routeId === null || mon.routeId === undefined) {
          mon.routeId = prev.routeId;
        }
        prev.location = 'PARTY';
        if (mon.nickname !== prev.nickname && callbacks.onNicknameChanged) {
          callbacks.onNicknameChanged(mon);
        }

        if (prev.hp > 0 && mon.hp === 0 && callbacks.onPokemonFainted) {
          this.pendingReleasePids.add(mon.pid);
          callbacks.onPokemonFainted(mon);
        }

        prev.hp = mon.hp;
        prev.nickname = mon.nickname;
      }
    }

    for (const mon of boxedMons) {
      activePids.add(mon.pid);
      const prev = this.knownPids.get(mon.pid);
      if (!prev) {
        this.knownPids.set(mon.pid, {
          routeId: mon.routeId,
          hp: mon.maxHp,
          speciesId: mon.speciesId,
          speciesName: mon.speciesName,
          nickname: mon.nickname,
          location: 'PC'
        });

        if (callbacks.onNewCapture) {
          callbacks.onNewCapture(mon);
        }
      } else {
        prev.location = 'PC';
      }
    }

    // Verifica Release apenas quando temos a leitura tanto da Party quanto do PC
    if (shouldScanPc) {
      for (const deadPid of Array.from(this.pendingReleasePids)) {
        if (!activePids.has(deadPid)) {
          const meta = this.knownPids.get(deadPid);
          this.pendingReleasePids.delete(deadPid);
          if (callbacks.onPokemonReleased && meta) {
            callbacks.onPokemonReleased(meta);
          }
        }
      }
    }

    return {
      inBattle,
      isDoubleBattle,
      party,
      currentRouteId
    };
  }
}
