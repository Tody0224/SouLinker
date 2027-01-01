/**
 * Clean-room expanded species table placeholder.
 * No copyrighted character names are bundled; runtime ROM parsing or user-supplied JSON packs provide display labels.
 */

export const QUETZAL_SPECIES_NAMES = Object.freeze({});
export const QUETZAL_NATIONAL_IDS = Object.freeze({});

export function getQuetzalSpeciesName(speciesId) {
  const id = Number(speciesId) || 0;
  return QUETZAL_SPECIES_NAMES[id] || '';
}

export function getQuetzalNationalId(speciesId) {
  const id = Number(speciesId) || 0;
  return QUETZAL_NATIONAL_IDS[id] || id;
}
