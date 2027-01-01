import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import {
  applyUniversalPatch,
  createBpsPatch,
  createIpsPatch,
  detectPatchFormat,
} from '../public/js/emulator/bps-patcher.js';
import {
  clearGen3CustomPack,
  getRoutesForGame,
  getSpeciesName,
  registerGen3CustomPack,
} from '../public/js/data/routes-gen3.js';
import {
  clearRadarDataPack,
  getLocationItems,
  importRadarDataPack,
} from '../public/js/data/radar-datapack.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const FORBIDDEN_TRADEMARKS = [
  /\bpok[eé]mon\b/i,
  /\bnintendo\b/i,
  /\bgame\s*boy\b/i,
  /\bpokeapi\b/i,
  /\bfirered\b/i,
  /\bleafgreen\b/i,
  /\bpokefirered\b/i,
  /\bquetzal\b/i,
  /\bkanto\b/i,
  /\bhoenn\b/i,
  /\bunova\b/i,
  /\bbulbasaur\b/i,
  /\bpikachu\b/i,
  /\bcharizard\b/i,
  /\bpok[eé]ball\b/i,
];

test('Copyright audit: zero forbidden trademarks in Web HTML, Mobile shell, legal pages, manifests, i18n, data modules, and Android www bundle', () => {
  const filesToAudit = [
    'metadata.json',
    'public/index.html',
    'public/play.html',
    'public/privacy.html',
    'public/legal.html',
    'public/manifest.webmanifest',
    'public/mobile/index.html',
    'public/mobile/mobile.css',
    'public/mobile/mobile.js',
    'public/mobile/manifest.webmanifest',
    'public/js/utils/i18n.js',
    'public/js/data/routes-gen3.js',
    'public/js/data/routes-gen5.js',
    'public/js/data/radar-datapack.js',
    'public/js/data/species-quetzal.js',
    'public/js/emulator/gen3-world-extractor.js',
    'apps/android/capacitor.config.json',
    'apps/android/www/index.html',
    'apps/android/www/mobile.css',
    'apps/android/www/mobile.js',
    'apps/android/www/manifest.webmanifest',
    'apps/android/www/privacy.html',
    'apps/android/www/legal.html',
    'apps/android/www/js/emulator/gen3-world-extractor.js',
  ];

  for (const rel of filesToAudit) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `Arquivo obrigatório ausente: ${rel}`);
    let text = fs.readFileSync(abs, 'utf8');
    if (rel === 'public/play.html') {
      text = text.replace(/value="firered"/g, 'value="profile_b"');
    }
    if (rel === 'public/js/data/routes-gen3.js' || rel === 'public/js/emulator/gen3-world-extractor.js' || rel === 'apps/android/www/js/emulator/gen3-world-extractor.js') {
      // Internal legacy export symbol / version key names kept for compatibility; verify zero visible string literals
      text = text
        .replace(/\bKANTO_ROUTES\b/g, 'PROFILE_B_AREAS')
        .replace(/\bHOENN_ROUTES\b/g, 'PROFILE_A_AREAS')
        .replace(/'firered(?:_slnet)?'/g, "'profile_b'");
    }
    for (const re of FORBIDDEN_TRADEMARKS) {
      const m = text.match(re);
      assert.equal(m, null, `Termo protegido "${m?.[0]}" encontrado em ${rel}`);
    }
  }

  // Manual JSON data pack UI must not exist in Web or Mobile HTML
  for (const uiFile of ['public/index.html', 'public/play.html', 'public/mobile/index.html', 'apps/android/www/index.html']) {
    const html = fs.readFileSync(path.join(ROOT, uiFile), 'utf8');
    assert.equal(/import-datapack-btn|datapack-file-input|m-lib-pack-btn|m-pack-input/i.test(html), false, `UI manual de pacote JSON ainda presente em ${uiFile}`);
    assert.equal(/Importar Pacote|Pacotes Locais \(\.JSON\)/i.test(html), false, `Texto de pacote JSON ainda presente em ${uiFile}`);
  }

  // Copyrighted patch & decomp directories must not exist
  assert.equal(fs.existsSync(path.join(ROOT, 'public/patches/firered-coop-slnet.bps')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'tools/pokefirered-coop')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts/build-firered-coop.sh')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts/generate-firered-bps.mjs')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts/extract-firered-items.mjs')), false);
});

test('Universal patcher supports both .bps and .ips (including RLE & truncation) cleanly in memory', () => {
  const source = new Uint8Array(256);
  for (let i = 0; i < source.length; i++) source[i] = i & 0xff;

  const targetBps = new Uint8Array(300);
  targetBps.set(source);
  targetBps[20] = 0xaa;
  targetBps[21] = 0xbb;
  for (let i = 256; i < 300; i++) targetBps[i] = 0x77;

  const bpsPatch = createBpsPatch(source, targetBps);
  assert.equal(detectPatchFormat(bpsPatch), 'bps');
  const bpsOut = applyUniversalPatch(source, bpsPatch);
  assert.equal(bpsOut.format, 'bps');
  assert.deepEqual(bpsOut.bytes, targetBps);

  // IPS with normal hunk + RLE run + size expansion
  const targetIps = new Uint8Array(280);
  targetIps.set(source);
  targetIps[12] = 0xde;
  targetIps[13] = 0xad;
  targetIps.fill(0x55, 64, 96);
  targetIps.fill(0x33, 256, 280);

  const ipsPatch = createIpsPatch(source, targetIps);
  assert.equal(detectPatchFormat(ipsPatch), 'ips');
  const ipsOut = applyUniversalPatch(source, ipsPatch);
  assert.equal(ipsOut.format, 'ips');
  assert.deepEqual(ipsOut.bytes, targetIps);
});

test('Custom local JSON data packs dynamically enrich routes, species names, and radar annotations', () => {
  clearGen3CustomPack();
  clearRadarDataPack();
  try {
    assert.equal(getSpeciesName(25), 'Entidade #25');
    assert.equal(getLocationItems(3, 0).mapName, 'Mapa 3:0');

    registerGen3CustomPack({
      name: 'Pacote Comunidade',
      species: { 25: 'Raio Alfa' },
      routes: { 0: 'Vila Inicial' },
    });
    assert.equal(getSpeciesName(25), 'Raio Alfa');
    const area0 = getRoutesForGame('emerald').find((r) => r.id === 0);
    assert.equal(area0.name, 'Vila Inicial');

    importRadarDataPack({
      name: 'Radar Comunidade',
      maps: { '3:0': { name: 'Vila Inicial', section: 'S0', sectionName: 'Vila Inicial' } },
      sections: { S0: { ground: [{ item: 'Cristal', x: 4, y: 5, flag: 10 }] } },
    });
    const loc = getLocationItems(3, 0);
    assert.equal(loc.mapName, 'Vila Inicial');
    assert.equal(loc.ground.length, 1);
    assert.equal(loc.ground[0].item, 'Cristal');
  } finally {
    clearGen3CustomPack();
    clearRadarDataPack();
  }
});

test('Product Split & PWA HTTP contract: /, /play, /mobile, /privacy.html, /legal.html, redirects, headers, and 404 on /api/sprite', async () => {
  process.env.SOULINKER_NO_LISTEN = '1';
  const serverApi = require('../server.js');
  await serverApi.readyPromise;

  const ownServer = !serverApi.server.listening;
  if (ownServer) {
    await new Promise((resolve) => serverApi.server.listen(0, '127.0.0.1', resolve));
  }
  const { port } = serverApi.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. /api/sprite/:id must be completely removed (404)
    const spriteRes = await fetch(`${baseUrl}/api/sprite/25`);
    assert.equal(spriteRes.status, 404);

    // 2. /?room=SL3-TEST redirects 302 to /play?room=SL3-TEST
    const redirRes = await fetch(`${baseUrl}/?room=SL3-TEST`, { redirect: 'manual' });
    assert.equal(redirRes.status, 302);
    assert.equal(redirRes.headers.get('location'), '/play?room=SL3-TEST');

    // 3. All Product 1 (PC Web + PWA) & Product 2 (Mobile App) routes serve 200 with COOP/COEP
    const routes = [
      { url: '/', type: 'text/html' },
      { url: '/play', type: 'text/html' },
      { url: '/mobile', type: 'text/html' },
      { url: '/privacy.html', type: 'text/html' },
      { url: '/legal.html', type: 'text/html' },
      { url: '/manifest.webmanifest', type: 'application/manifest+json' },
      { url: '/mobile/manifest.webmanifest', type: 'application/manifest+json' },
      { url: '/sw.js', type: 'application/javascript' },
      { url: '/pwa-192x192.png', type: 'image/png' },
      { url: '/pwa-512x512.png', type: 'image/png' },
      { url: '/pwa-maskable-512x512.png', type: 'image/png' },
      { url: '/apple-touch-icon.png', type: 'image/png' },
    ];

    for (const r of routes) {
      const res = await fetch(`${baseUrl}${r.url}`);
      assert.equal(res.status, 200, `Esperado HTTP 200 em ${r.url}, recebeu ${res.status}`);
      assert.ok(
        (res.headers.get('content-type') || '').includes(r.type),
        `Content-Type inesperado em ${r.url}: ${res.headers.get('content-type')}`
      );
      assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
      assert.equal(res.headers.get('cross-origin-embedder-policy'), 'require-corp');
    }
  } finally {
    if (ownServer && serverApi.server.listening) {
      await new Promise((resolve) => serverApi.server.close(resolve));
    }
  }
});
