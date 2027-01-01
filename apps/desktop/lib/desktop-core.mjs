import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Sanitizes a save filename so it can never escape the dedicated local saves directory.
 */
export function sanitizeSaveFilename(rawName, fallbackExt = '.sav') {
  const normalized = String(rawName || '').replace(/\0/g, '').replace(/\\/g, '/');
  const base = path.posix.basename(normalized).trim();
  const safeChars = base.replace(/[^A-Za-z0-9._ -]/g, '_').replace(/^[._]+/, '');
  const extMatch = safeChars.match(/\.(sav|dsv)$/i);
  const ext = extMatch ? extMatch[0].toLowerCase() : fallbackExt;
  const stem = safeChars.replace(/\.(sav|dsv|gba|nds|gbc|gb)$/i, '').trim() || 'soulinker_save';
  return `${stem.slice(0, 96)}${ext}`;
}

/**
 * Atomically writes a save binary to `savesDir/<sanitizedName>` (temp file + rename).
 */
export function writeSaveAtomic(savesDir, rawName, bytes) {
  if (!savesDir) throw new Error('savesDir is required');
  fs.mkdirSync(savesDir, { recursive: true });
  const fileName = sanitizeSaveFilename(rawName);
  const destPath = path.join(savesDir, fileName);
  const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  fs.writeFileSync(tmpPath, buf);
  fs.renameSync(tmpPath, destPath);
  return { fileName, fullPath: destPath, size: buf.length };
}

/**
 * Reads a local save binary from `savesDir`, returning null if missing.
 */
export function readSaveFile(savesDir, rawName) {
  if (!savesDir) return null;
  const fileName = sanitizeSaveFilename(rawName);
  const fullPath = path.join(savesDir, fileName);
  if (!fs.existsSync(fullPath)) return null;
  const data = fs.readFileSync(fullPath);
  return { fileName, fullPath, bytes: new Uint8Array(data) };
}

/**
 * Lists all .sav / .dsv files inside `savesDir`.
 */
export function listSaveFiles(savesDir) {
  if (!savesDir || !fs.existsSync(savesDir)) return [];
  return fs
    .readdirSync(savesDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(sav|dsv)$/i.test(entry.name))
    .map((entry) => {
      const fullPath = path.join(savesDir, entry.name);
      const stat = fs.statSync(fullPath);
      return { name: entry.name, size: stat.size, mtimeMs: stat.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/**
 * Starts a loopback-only HTTP server (127.0.0.1 on an ephemeral port) serving `wwwDir`
 * with strict COOP/COEP headers required by SharedArrayBuffer / mGBA WASM offline.
 */
export function createLocalStaticServer(wwwDir) {
  const rootDir = path.resolve(wwwDir);

  const server = http.createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let relPath = decodeURIComponent(reqUrl.pathname || '/');
      if (relPath === '/' || relPath === '/play') {
        relPath = '/play.html';
      }

      const resolved = path.resolve(rootDir, `.${relPath}`);
      if (!resolved.startsWith(rootDir + path.sep) && resolved !== rootDir) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      const ext = path.extname(resolved).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const data = fs.readFileSync(resolved);

      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': data.length,
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    } catch {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal error');
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}/play`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

export const DEFAULT_GITHUB_OWNER = 'Tody0224';
export const DEFAULT_GITHUB_REPO = 'SouLinker';

/**
 * Validates and normalizes a remote Co-op server URL entered by the user.
 * Accepts http(s):// and ws(s):// origins; bare hosts default to https://
 * (or http:// for localhost/LAN IP addresses). Returns '' for invalid input.
 */
export function normalizeCoopServerUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';

  let candidate = trimmed;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    const isLocalHost = /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+)(:\d+)?(\/|$)/i.test(candidate);
    candidate = `${isLocalHost ? 'http' : 'https'}://${candidate}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return '';
  }

  if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) {
    return '';
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${cleanPath}`;
}

/**
 * Converts a normalized server URL into a WebSocket URL (ws:// or wss://).
 * Falls back to the provided origin/protocol when serverUrl is empty.
 */
export function buildWebSocketUrlFromServer(serverUrl, fallbackOrigin = '', fallbackProtocol = 'http:') {
  const normalized = normalizeCoopServerUrl(serverUrl);
  if (normalized) {
    if (normalized.startsWith('https://')) return `wss://${normalized.slice('https://'.length)}`;
    if (normalized.startsWith('http://')) return `ws://${normalized.slice('http://'.length)}`;
    return normalized;
  }
  const cleanOrigin = String(fallbackOrigin || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!cleanOrigin) return '';
  const wsProto = fallbackProtocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProto}//${cleanOrigin}`;
}

/**
 * Compares two semantic version strings (e.g. "v3.1.0" vs "3.0.0").
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a, b) {
  const parse = (value) =>
    String(value || '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0);

  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

/**
 * Returns true when electron-updater can replace the running app binary in place.
 * Windows NSIS installers and Linux AppImages support in-place updates; .deb packages open Releases.
 */
export function isSelfUpdatablePlatform(platform, env = {}) {
  if (platform === 'win32') return true;
  if (platform === 'linux') return Boolean(env && env.APPIMAGE);
  return false;
}

