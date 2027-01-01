/**
 * Compatibility re-export of clean-room radar data pack loader.
 */
export {
  RADAR_MAP_META as FIRERED_MAP_META,
  RADAR_SECTION_ITEMS as FIRERED_SECTION_ITEMS,
  importRadarDataPack,
  clearRadarDataPack,
  hasRadarDataPack,
  getRadarDataPackInfo,
  getLocationItems as getFireRedLocationItems,
  formatRelativeItemPosition,
} from './radar-datapack.js';
