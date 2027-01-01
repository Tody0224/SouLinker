import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  sanitizeSaveFilename,
  writeSaveAtomic,
  readSaveFile,
  listSaveFiles,
  createLocalStaticServer,
  normalizeCoopServerUrl,
  buildWebSocketUrlFromServer,
  compareSemver,
  isSelfUpdatablePlatform,
} from '../apps/desktop/lib/desktop-core.mjs';
import {
  DEFAULT_GAMEPAD_MAP,
  DEFAULT_ANALOG_DEADZONE,
  sampleGamepadState,
} from '../public/js/emulator/gamepad-controller.js';
import {
  detectVisitorPlatform,
  detectPlayTarget,
  buildArtifactDownloadUrl,
} from '../public/js/utils/portal-downloads.js';
import {
  normalizeSocketServerUrl,
  SoulLinkSocketClient,
} from '../public/js/net/socket-client.js';

const ROOT = path.resolve(process.cwd());

test('sanitizeSaveFilename blocks path traversal and normalizes save extensions', () => {
  assert.equal(sanitizeSaveFilename('../../etc/passwd'), 'passwd.sav');
  assert.equal(sanitizeSaveFilename('..\\..\\Windows\\system.ini'), 'system.ini.sav');
  assert.equal(sanitizeSaveFilename('my_rom.gba'), 'my_rom.sav');
  assert.equal(sanitizeSaveFilename('my_rom.sav'), 'my_rom.sav');
  assert.equal(sanitizeSaveFilename('dualscreen.dsv'), 'dualscreen.dsv');
  assert.equal(sanitizeSaveFilename('...\0...'), 'soulinker_save.sav');
});

test('writeSaveAtomic, readSaveFile and listSaveFiles persist saves safely', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soulinker-saves-'));
  try {
    const payload = new Uint8Array([0x53, 0x4c, 0x33, 0x00, 0xff, 0x2a]);
    const written = writeSaveAtomic(tmpDir, '../adventure_rom.gba', payload);
    assert.equal(written.fileName, 'adventure_rom.sav');
    assert.equal(written.size, payload.length);
    assert.equal(path.dirname(written.fullPath), tmpDir);

    const loaded = readSaveFile(tmpDir, 'adventure_rom.sav');
    assert.ok(loaded);
    assert.deepEqual(Array.from(loaded.bytes), Array.from(payload));

    const list = listSaveFiles(tmpDir);
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'adventure_rom.sav');
    assert.equal(list[0].size, payload.length);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createLocalStaticServer serves /play with COOP/COEP headers and blocks path traversal', async () => {
  const wwwDir = fs.existsSync(path.join(ROOT, 'apps', 'desktop', 'www', 'play.html'))
    ? path.join(ROOT, 'apps', 'desktop', 'www')
    : path.join(ROOT, 'public');

  const srv = await createLocalStaticServer(wwwDir);
  try {
    const playRes = await fetch(`http://127.0.0.1:${srv.port}/play`);
    assert.equal(playRes.status, 200);
    assert.equal(playRes.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(playRes.headers.get('cross-origin-embedder-policy'), 'require-corp');
    assert.equal(playRes.headers.get('cross-origin-resource-policy'), 'same-origin');
    const html = await playRes.text();
    assert.match(html, /SouLinker/i);

    // Path traversal via encoded parent segments must never escape wwwDir
    const traversalRes = await fetch(`http://127.0.0.1:${srv.port}/%2e%2e/package.json`);
    assert.ok(traversalRes.status === 403 || traversalRes.status === 404);
  } finally {
    await srv.close();
  }
});

test('sampleGamepadState maps W3C standard buttons, R2 FastForward and left stick deadzone', () => {
  assert.equal(DEFAULT_GAMEPAD_MAP[7], 'FastForward');
  assert.equal(DEFAULT_ANALOG_DEADZONE, 0.38);

  const buttons = Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }));
  buttons[1] = { pressed: true, value: 1 };   // A
  buttons[7] = { pressed: false, value: 0.85 }; // R2 analog trigger -> FastForward
  buttons[9] = { pressed: true, value: 1 };   // Start

  const state = sampleGamepadState({
    connected: true,
    buttons,
    axes: [-0.75, 0.12], // Left pressed; Y inside deadzone
  });

  assert.equal(state.has('A'), true);
  assert.equal(state.has('FastForward'), true);
  assert.equal(state.has('Start'), true);
  assert.equal(state.has('Left'), true);
  assert.equal(state.has('Right'), false);
  assert.equal(state.has('Up'), false);
  assert.equal(state.has('Down'), false);

  const disconnected = sampleGamepadState({ connected: false, buttons, axes: [-1, -1] });
  assert.equal(disconnected.size, 0);
});

test('detectVisitorPlatform and buildArtifactDownloadUrl resolve Windows, Linux and Android', () => {
  assert.equal(
    detectVisitorPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32'),
    'windows',
  );
  assert.equal(
    detectVisitorPlatform('Mozilla/5.0 (X11; Ubuntu; Linux x86_64)', 'Linux x86_64'),
    'linux',
  );
  assert.equal(
    detectVisitorPlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8)', 'Linux armv8l'),
    'android',
  );
  assert.equal(detectVisitorPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', 'MacIntel'), 'other');

  assert.equal(detectPlayTarget('Mozilla/5.0 (X11; Linux x86_64)', 'Linux x86_64', 1440, false), '/play');
  assert.equal(detectPlayTarget('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32', 1440, false), '/play');
  assert.equal(detectPlayTarget('Mozilla/5.0 (Linux; Android 14; Pixel 8)', 'Linux armv8l', 412, true), '/mobile');
  assert.equal(detectPlayTarget('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', 'iPhone', 390, true), '/mobile');
  assert.equal(detectPlayTarget('Mozilla/5.0 (X11; Linux x86_64)', 'Linux x86_64', 420, true), '/mobile');

  assert.equal(
    buildArtifactDownloadUrl(
      { releaseBaseUrl: 'https://github.com/org/soulinker/releases/download/v3.0.0/' },
      { fileName: 'SouLinker-3.0.0-linux-x64.deb' },
    ),
    'https://github.com/org/soulinker/releases/download/v3.0.0/SouLinker-3.0.0-linux-x64.deb',
  );
  assert.equal(
    buildArtifactDownloadUrl(
      { releaseBaseUrl: '' },
      { fileName: 'SouLinker-3.0.0-linux-x64.deb' },
    ),
    '',
  );
  assert.equal(
    buildArtifactDownloadUrl(
      { releaseBaseUrl: '' },
      { url: 'https://cdn.example.com/SouLinker.AppImage', fileName: 'SouLinker.AppImage' },
    ),
    'https://cdn.example.com/SouLinker.AppImage',
  );
});

test('Mobile Co-op drawer no longer renders Coordenadas Atuais block', () => {
  const mobileHtmlPath = path.join(ROOT, 'public', 'mobile', 'index.html');
  const mobileHtml = fs.readFileSync(mobileHtmlPath, 'utf8');
  assert.match(mobileHtml, /id="sheet-coop-title">Sala Co-op</);
  assert.doesNotMatch(mobileHtml, /Coordenadas Atuais/i);
  assert.doesNotMatch(mobileHtml, /m-radar-map|m-radar-x|m-radar-y/);

  const androidHtmlPath = path.join(ROOT, 'apps', 'android', 'www', 'index.html');
  if (fs.existsSync(androidHtmlPath)) {
    const androidHtml = fs.readFileSync(androidHtmlPath, 'utf8');
    assert.doesNotMatch(androidHtml, /Coordenadas Atuais/i);
    assert.doesNotMatch(androidHtml, /m-radar-map|m-radar-x|m-radar-y/);
  }
});

test('Portal index.html includes Windows/Linux Downloads and Debian/Ubuntu guide with clean-room copy', () => {
  const portalHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(portalHtml, /id="downloads"/);
  assert.match(portalHtml, /id="guia-linux"/);
  assert.match(portalHtml, /Debian/);
  assert.match(portalHtml, /Ubuntu/);
  assert.match(portalHtml, /sudo apt install \.\/SouLinker-3\.0\.0-linux-x64\.deb/);
  assert.match(portalHtml, /libfuse2/);
  assert.match(portalHtml, /chmod \+x ~\/Downloads\/SouLinker-3\.0\.0-linux-x64\.AppImage/);
  assert.match(portalHtml, /\.exe/);

  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'public', 'downloads-manifest.json'), 'utf8'),
  );
  assert.ok(manifest.platforms?.windows?.artifacts?.length >= 2);
  assert.ok(manifest.platforms?.linux?.artifacts?.length >= 2);

  const auditedFiles = [
    path.join(ROOT, 'public', 'downloads-manifest.json'),
    path.join(ROOT, 'apps', 'desktop', 'package.json'),
    path.join(ROOT, 'public', 'js', 'emulator', 'gamepad-controller.js'),
    path.join(ROOT, 'public', 'js', 'utils', 'portal-downloads.js'),
  ];
  const forbidden = /\b(nintendo|pok[eé]mon|game\s*freak|the\s+pok[eé]mon\s+company|game\s*boy\s*advance|fire\s*red|leaf\s*green|emerald\s+version)\b/i;
  for (const filePath of auditedFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.doesNotMatch(content, forbidden, `Clean-room violation in ${filePath}`);
  }
});

test('Portal header nav uses Download tab consistently on index, privacy and legal pages', () => {
  for (const rel of ['index.html', 'privacy.html', 'legal.html']) {
    const html = fs.readFileSync(path.join(ROOT, 'public', rel), 'utf8');
    assert.match(html, /<a href="(?:\/)?#downloads">Download<\/a>/);
    assert.doesNotMatch(html, /<a href="(?:\/)?#plataformas">Plataformas<\/a>/);
  }
});

test('Desktop Co-op server URL normalization and WebSocket conversion work safely', () => {
  assert.equal(normalizeCoopServerUrl(''), '');
  assert.equal(normalizeCoopServerUrl('soulinker.koyeb.app/'), 'https://soulinker.koyeb.app');
  assert.equal(normalizeCoopServerUrl('localhost:3000'), 'http://localhost:3000');
  assert.equal(normalizeCoopServerUrl('192.168.0.15:3000/'), 'http://192.168.0.15:3000');
  assert.equal(normalizeCoopServerUrl('wss://coop.example.com/ws/'), 'wss://coop.example.com/ws');
  assert.equal(normalizeCoopServerUrl('javascript:alert(1)'), '');
  assert.equal(normalizeCoopServerUrl('ftp://invalid.host'), '');

  assert.equal(
    buildWebSocketUrlFromServer('https://soulinker.koyeb.app/', '127.0.0.1:41234', 'http:'),
    'wss://soulinker.koyeb.app',
  );
  assert.equal(
    buildWebSocketUrlFromServer('http://192.168.0.10:3000', '127.0.0.1:41234', 'http:'),
    'ws://192.168.0.10:3000',
  );
  assert.equal(
    buildWebSocketUrlFromServer('', 'soulinker.example.com', 'https:'),
    'wss://soulinker.example.com',
  );

  assert.equal(normalizeSocketServerUrl('soulinker.koyeb.app'), 'wss://soulinker.koyeb.app');
  assert.equal(normalizeSocketServerUrl('file:///etc/passwd'), '');
});

test('SoulLinkSocketClient skips reconnect loop when unconfigured in desktop mode and returns false on send', () => {
  let reportedState = null;
  let reportedConnected = null;
  const client = new SoulLinkSocketClient(
    {
      onConnectionChange: (ok, state) => {
        reportedConnected = ok;
        reportedState = state;
      },
    },
    { isDesktop: true, serverUrl: '' },
  );

  assert.equal(client.isConfigured(), false);
  client.connect();
  assert.equal(reportedConnected, false);
  assert.equal(reportedState, 'unconfigured');
  assert.equal(client.connectionState, 'unconfigured');
  assert.equal(client.send({ type: 'JOIN_ROOM', mode: 'create' }), false);
});

test('Auto-updater helpers, package.json publish config, and workflow metadata globs are valid', () => {
  assert.equal(compareSemver('v3.0.1', '3.0.0'), 1);
  assert.equal(compareSemver('3.0.0', 'v3.0.0'), 0);
  assert.equal(compareSemver('2.9.9', '3.0.0'), -1);

  assert.equal(isSelfUpdatablePlatform('win32', {}), true);
  assert.equal(isSelfUpdatablePlatform('linux', { APPIMAGE: '/tmp/SouLinker.AppImage' }), true);
  assert.equal(isSelfUpdatablePlatform('linux', {}), false);

  const desktopPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'desktop', 'package.json'), 'utf8'));
  assert.ok(desktopPkg.dependencies?.['electron-updater']);
  assert.equal(desktopPkg.build?.publish?.[0]?.provider, 'github');
  assert.equal(desktopPkg.build?.publish?.[0]?.owner, 'Tody0224');
  assert.equal(desktopPkg.build?.publish?.[0]?.repo, 'SouLinker');

  const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'build-desktop.yml'), 'utf8');
  assert.match(workflow, /latest\*\.yml/);
  assert.match(workflow, /\.blockmap/);
});

test('Desktop browsers are redirected away from /mobile to /play and trap links are removed', async () => {
  const mobileHtml = fs.readFileSync(path.join(ROOT, 'public', 'mobile', 'index.html'), 'utf8');
  assert.match(mobileHtml, /location\.replace\(['"]\/play['"]\)/);

  const playHtml = fs.readFileSync(path.join(ROOT, 'public', 'play.html'), 'utf8');
  assert.doesNotMatch(playHtml, /href="\/mobile"/);

  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(serverSrc, /pathname === '\/mobile'/);
  assert.match(serverSrc, /Location:\s*'\/play'/);

  process.env.SOULINKER_NO_LISTEN = '1';
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const serverApi = require('../server.js');
  await serverApi.readyPromise;

  const ownServer = !serverApi.server.listening;
  if (ownServer) {
    await new Promise((resolve) => serverApi.server.listen(0, '127.0.0.1', resolve));
  }
  const { port } = serverApi.server.address();
  try {
    const desktopRes = await fetch(`http://127.0.0.1:${port}/mobile`, {
      redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36' },
    });
    assert.equal(desktopRes.status, 302);
    assert.equal(desktopRes.headers.get('location'), '/play');

    const mobileRes = await fetch(`http://127.0.0.1:${port}/mobile`, {
      redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36' },
    });
    assert.equal(mobileRes.status, 200);
  } finally {
    if (ownServer && serverApi.server.listening) {
      await new Promise((resolve) => serverApi.server.close(resolve));
    }
  }
});


