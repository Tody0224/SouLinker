import test from 'node:test';
import assert from 'node:assert/strict';
import { translate, normalizeLang, TRANSLATIONS } from '../public/js/utils/i18n.js';
import { buildRomCacheKeys, loadCachedRom, saveCachedRom } from '../public/js/utils/rom-cache.js';

test('i18n translates PT-BR and EN keys cleanly with variable interpolation', () => {
  assert.equal(normalizeLang('en-US'), 'en');
  assert.equal(normalizeLang('pt-BR'), 'pt');
  assert.equal(normalizeLang(''), 'pt');

  assert.equal(translate('encountersTitle', 'pt'), 'Encontros');
  assert.equal(translate('encountersTitle', 'en'), 'Encounters');
  assert.equal(
    translate('statsSummary', 'en', { open: 41, active: 1, dead: 0 }),
    '41 open · 1 active · 0 inactive'
  );
  assert.equal(
    translate('statsSummary', 'pt', { open: 41, active: 1, dead: 0 }),
    '41 livres · 1 ativas · 0 inativas'
  );

  // Every key in pt must also exist in en
  for (const key of Object.keys(TRANSLATIONS.pt)) {
    assert.ok(key in TRANSLATIONS.en, `Missing EN translation for key: ${key}`);
  }
});

test('rom-cache builds room-scoped + console fallback keys and safely degrades without IndexedDB', async () => {
  assert.deepEqual(buildRomCacheKeys('gba', 'FRD-1234-ABCD'), [
    'gba:room:FRD-1234-ABCD',
    'gba:last'
  ]);
  assert.deepEqual(buildRomCacheKeys('nds', ''), ['nds:last']);

  // Node environment has no indexedDB — functions must resolve cleanly without throwing
  assert.equal(await saveCachedRom('gba', 'FRD-1234', 'firered.gba', new Uint8Array([1, 2, 3])), false);
  assert.equal(await loadCachedRom('gba', 'FRD-1234'), null);
});
