import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '../..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const WWW_DIR = path.join(DESKTOP_ROOT, 'www');

const FORBIDDEN_PATTERNS = [
  /\bpok[eé]mon\b/i,
  /\bnintendo\b/i,
  /\bgame\s*boy\b/i,
  /\bpokeapi\b/i,
  /\bfirered\b/i,
  /\bleafgreen\b/i,
  /\bpokefirered\b/i,
];

function copyDirClean(src, dest, { excludeDirs = new Set(), excludeFiles = new Set() } = {}) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.isDirectory() && excludeDirs.has(entry.name)) continue;
    if (entry.isFile() && excludeFiles.has(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirClean(srcPath, destPath, { excludeDirs, excludeFiles });
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function auditBundleForCopyright(dir) {
  const violations = [];
  const checkExt = new Set(['.html', '.css', '.webmanifest', '.json']);

  function walk(currentDir) {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'vendor' || entry.name === 'fonts') continue;
        walk(fullPath);
      } else if (entry.isFile()) {
        if (/pokefirered|pokemon/i.test(entry.name)) {
          violations.push(`Arquivo proibido encontrado: ${path.relative(WWW_DIR, fullPath)}`);
        }
        const ext = path.extname(entry.name).toLowerCase();
        if (checkExt.has(ext)) {
          let content = fs.readFileSync(fullPath, 'utf8');
          if (entry.name === 'play.html') {
            content = content.replace(/value="firered"/g, 'value="profile_b"');
          }
          for (const regex of FORBIDDEN_PATTERNS) {
            const match = content.match(regex);
            if (match) {
              violations.push(
                `Termo protegido "${match[0]}" em ${path.relative(WWW_DIR, fullPath)}`,
              );
            }
          }
        }
      }
    }
  }

  walk(dir);
  return violations;
}

function main() {
  fs.rmSync(WWW_DIR, { recursive: true, force: true });
  fs.mkdirSync(WWW_DIR, { recursive: true });

  // 1. HTML pages for Desktop PC workspace + legal compliance
  for (const file of [
    'play.html',
    'privacy.html',
    'legal.html',
    'manifest.webmanifest',
    'pwa-192x192.png',
    'pwa-512x512.png',
    'pwa-maskable-512x512.png',
    'apple-touch-icon.png',
  ]) {
    const src = path.join(PUBLIC_DIR, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(WWW_DIR, file));
    }
  }

  // 2. Styles, JS modules, WASM cores, self-hosted fonts, and SouLinker brand assets
  copyDirClean(path.join(PUBLIC_DIR, 'css'), path.join(WWW_DIR, 'css'));
  copyDirClean(path.join(PUBLIC_DIR, 'js'), path.join(WWW_DIR, 'js'));

  if (fs.existsSync(path.join(PUBLIC_DIR, 'vendor'))) {
    copyDirClean(path.join(PUBLIC_DIR, 'vendor'), path.join(WWW_DIR, 'vendor'));
  }
  if (fs.existsSync(path.join(PUBLIC_DIR, 'fonts'))) {
    copyDirClean(path.join(PUBLIC_DIR, 'fonts'), path.join(WWW_DIR, 'fonts'));
  }
  copyDirClean(path.join(PUBLIC_DIR, 'assets'), path.join(WWW_DIR, 'assets'), {
    excludeDirs: new Set(['aistudio']),
  });

  // 3. Automated clean-room copyright audit
  const violations = auditBundleForCopyright(WWW_DIR);
  if (violations.length > 0) {
    console.error('[SouLinker Desktop Build] Falha na auditoria de direitos autorais:');
    for (const v of violations) console.error(' -', v);
    process.exit(1);
  }

  console.log(`[SouLinker Desktop Build] Bundle Desktop gerado com sucesso em ${WWW_DIR}`);
}

main();
