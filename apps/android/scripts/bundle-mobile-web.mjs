import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ANDROID_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(ANDROID_ROOT, '../..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const WWW_DIR = path.join(ANDROID_ROOT, 'www');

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

function rewriteWebViewPaths(text) {
  return text
    .replaceAll('href="/mobile/mobile.css"', 'href="./mobile.css"')
    .replaceAll('href="/mobile/manifest.webmanifest"', 'href="./manifest.webmanifest"')
    .replaceAll('src="/mobile/mobile.js"', 'src="./mobile.js"')
    .replaceAll('src="/js/', 'src="./js/')
    .replaceAll("from '/js/", "from './js/")
    .replaceAll('from "/js/', 'from "./js/')
    .replaceAll('href="/assets/', 'href="./assets/')
    .replaceAll('src="/assets/', 'src="./assets/')
    .replaceAll("url('/fonts/", "url('./fonts/")
    .replaceAll('url("/fonts/', 'url("./fonts/')
    .replaceAll('href="/css/portal.css"', 'href="./css/portal.css"')
    .replaceAll('href="/privacy.html"', 'href="./privacy.html"')
    .replaceAll('href="/legal.html"', 'href="./legal.html"')
    .replaceAll('href="/apple-touch-icon.png"', 'href="./apple-touch-icon.png"')
    .replaceAll('src="/pwa-', 'src="./pwa-')
    .replaceAll('"/pwa-', '"./pwa-');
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
        if (/firered|pokefirered|pokemon/i.test(entry.name)) {
          violations.push(`Arquivo proibido encontrado: ${path.relative(WWW_DIR, fullPath)}`);
        }
        const ext = path.extname(entry.name).toLowerCase();
        if (checkExt.has(ext)) {
          const content = fs.readFileSync(fullPath, 'utf8');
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

  // 1. Shell mobile independente (public/mobile/* -> apps/android/www/*)
  const mobileHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'mobile', 'index.html'), 'utf8');
  fs.writeFileSync(path.join(WWW_DIR, 'index.html'), rewriteWebViewPaths(mobileHtml), 'utf8');

  const mobileCss = fs.readFileSync(path.join(PUBLIC_DIR, 'mobile', 'mobile.css'), 'utf8');
  fs.writeFileSync(path.join(WWW_DIR, 'mobile.css'), rewriteWebViewPaths(mobileCss), 'utf8');

  const mobileJs = fs.readFileSync(path.join(PUBLIC_DIR, 'mobile', 'mobile.js'), 'utf8');
  fs.writeFileSync(path.join(WWW_DIR, 'mobile.js'), rewriteWebViewPaths(mobileJs), 'utf8');

  const mobileManifest = fs.readFileSync(path.join(PUBLIC_DIR, 'mobile', 'manifest.webmanifest'), 'utf8');
  fs.writeFileSync(
    path.join(WWW_DIR, 'manifest.webmanifest'),
    rewriteWebViewPaths(mobileManifest),
    'utf8',
  );

  // 2. Módulos compartilhados clean-room (JS, WASM vendor, fontes self-hosted)
  copyDirClean(path.join(PUBLIC_DIR, 'js'), path.join(WWW_DIR, 'js'), {
    excludeFiles: new Set(['app.js', 'firered-map-items.js', 'species-quetzal.js']),
  });

  if (fs.existsSync(path.join(PUBLIC_DIR, 'vendor'))) {
    copyDirClean(path.join(PUBLIC_DIR, 'vendor'), path.join(WWW_DIR, 'vendor'));
  }

  if (fs.existsSync(path.join(PUBLIC_DIR, 'fonts'))) {
    copyDirClean(path.join(PUBLIC_DIR, 'fonts'), path.join(WWW_DIR, 'fonts'));
  }

  // 3. Apenas os assets originais da marca SouLinker (exclui public/assets/aistudio/)
  copyDirClean(path.join(PUBLIC_DIR, 'assets'), path.join(WWW_DIR, 'assets'), {
    excludeDirs: new Set(['aistudio']),
  });

  // 4. Ícones PWA + Páginas legais obrigatórias da Play Store
  for (const iconFile of [
    'pwa-192x192.png',
    'pwa-512x512.png',
    'pwa-maskable-512x512.png',
    'apple-touch-icon.png',
  ]) {
    const src = path.join(PUBLIC_DIR, iconFile);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(WWW_DIR, iconFile));
    }
  }

  fs.mkdirSync(path.join(WWW_DIR, 'css'), { recursive: true });
  const portalCss = fs.readFileSync(path.join(PUBLIC_DIR, 'css', 'portal.css'), 'utf8');
  fs.writeFileSync(
    path.join(WWW_DIR, 'css', 'portal.css'),
    portalCss.replaceAll("url('/fonts/", "url('../fonts/"),
    'utf8',
  );

  for (const legalFile of ['privacy.html', 'legal.html']) {
    const raw = fs.readFileSync(path.join(PUBLIC_DIR, legalFile), 'utf8');
    fs.writeFileSync(path.join(WWW_DIR, legalFile), rewriteWebViewPaths(raw), 'utf8');
  }

  // 5. Auditoria automática de direitos autorais antes de concluir o bundle
  const violations = auditBundleForCopyright(WWW_DIR);
  if (violations.length > 0) {
    console.error('[SouLinker Mobile Build] Falha na auditoria de direitos autorais:');
    for (const v of violations) console.error(' -', v);
    process.exit(1);
  }

  console.log(`[SouLinker Mobile Build] Bundle Android gerado com sucesso em ${WWW_DIR}`);
}

main();
