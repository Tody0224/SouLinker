/**
 * Portal Downloads controller:
 * - Detects visitor OS (Windows / Linux / Android) to highlight the matching installer
 * - Loads /downloads-manifest.json for versioned artifact links
 * - Powers the Debian & Ubuntu interactive installation guide tabs + one-click command copy
 * - Provides a clean local build / release guide modal when releaseBaseUrl is not yet configured
 */

export function detectVisitorPlatform(userAgent = '', platformHint = '') {
  const ua = String(userAgent || '').toLowerCase();
  const plat = String(platformHint || '').toLowerCase();
  const combined = `${ua} ${plat}`;
  if (/android/.test(combined)) return 'android';
  if (/win32|win64|windows|wow64/.test(combined)) return 'windows';
  if (/linux|x11|ubuntu|debian|fedora|arch|cros/.test(combined)) return 'linux';
  return 'other';
}

export function detectPlayTarget(userAgent = '', platformHint = '', viewportWidth = 1280, isCoarsePointer = false) {
  const ua = String(userAgent || '').toLowerCase();
  const plat = String(platformHint || '').toLowerCase();
  const combined = `${ua} ${plat}`;
  if (/android|iphone|ipad|ipod|mobile|blackberry|iemobile|opera mini/.test(combined)) {
    return '/mobile';
  }
  if (isCoarsePointer && Number(viewportWidth) > 0 && Number(viewportWidth) <= 820) {
    return '/mobile';
  }
  return '/play';
}

export function buildArtifactDownloadUrl(manifest, artifact) {
  if (!manifest || !artifact) return '';
  if (artifact.url && /^https?:\/\//i.test(artifact.url)) return artifact.url;
  const base = String(manifest.releaseBaseUrl || '').trim().replace(/\/+$/, '');
  if (!base || !artifact.fileName) return '';
  return `${base}/${encodeURIComponent(artifact.fileName)}`;
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', 'true');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(ta);
  return ok;
}

function initGuideTabs() {
  const tabs = Array.from(document.querySelectorAll('[data-linux-tab]'));
  const panels = Array.from(document.querySelectorAll('[data-linux-panel]'));
  if (!tabs.length || !panels.length) return;

  const activate = (key) => {
    for (const tab of tabs) {
      const isActive = tab.dataset.linuxTab === key;
      tab.classList.toggle('active', isActive);
      tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
    }
    for (const panel of panels) {
      panel.classList.toggle('hidden', panel.dataset.linuxPanel !== key);
    }
  };

  for (const tab of tabs) {
    tab.addEventListener('click', () => activate(tab.dataset.linuxTab));
  }
}

function initCopyButtons() {
  const copyBtns = Array.from(document.querySelectorAll('[data-copy-cmd]'));
  for (const btn of copyBtns) {
    btn.addEventListener('click', async () => {
      const targetId = btn.dataset.copyCmd;
      const codeEl = targetId ? document.getElementById(targetId) : null;
      const text = codeEl ? codeEl.innerText.trim() : btn.dataset.copyText || '';
      if (!text) return;
      const original = btn.textContent;
      try {
        await copyTextToClipboard(text);
        btn.textContent = 'Copiado!';
        btn.classList.add('copied');
        setTimeout(() => {
          btn.textContent = original;
          btn.classList.remove('copied');
        }, 1800);
      } catch {
        btn.textContent = 'Selecione e copie';
        setTimeout(() => {
          btn.textContent = original;
        }, 1800);
      }
    });
  }
}

function initBuildModal() {
  const modal = document.getElementById('desktop-build-modal');
  if (!modal) return null;

  const titleEl = document.getElementById('desktop-build-modal-title');
  const fileEl = document.getElementById('desktop-build-modal-file');
  const cmdEl = document.getElementById('desktop-build-modal-cmd');
  const closeBtns = modal.querySelectorAll('[data-close-build-modal]');

  const close = () => modal.classList.add('hidden');
  for (const btn of closeBtns) btn.addEventListener('click', close);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) close();
  });

  return {
    open({ label, fileName }) {
      if (titleEl) titleEl.textContent = label || 'Instalador Desktop';
      if (fileEl) fileEl.textContent = fileName || 'SouLinker-3.0.0';
      if (cmdEl) cmdEl.textContent = '';
      modal.classList.remove('hidden');
    },
    close,
  };
}

async function initPortalDownloads() {
  initGuideTabs();
  initCopyButtons();
  const modal = initBuildModal();

  const isCoarsePointer = Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
  const playTarget = detectPlayTarget(
    navigator.userAgent,
    navigator.userAgentData?.platform || navigator.platform || '',
    window.innerWidth || 1280,
    isCoarsePointer,
  );
  const smartPlayLinks = Array.from(document.querySelectorAll('[data-smart-play-btn]'));
  for (const link of smartPlayLinks) {
    link.setAttribute('href', playTarget);
    if (link.dataset.smartPlayTitle === 'true') {
      link.setAttribute('title', playTarget === '/mobile' ? 'Abrir versão celular' : 'Abrir no navegador');
    }
  }
  const mobileOnlyLinks = Array.from(document.querySelectorAll('[data-mobile-only-link]'));
  for (const link of mobileOnlyLinks) {
    link.classList.toggle('hidden', playTarget !== '/mobile');
  }

  let manifest = null;
  try {
    const res = await fetch('/downloads-manifest.json', { cache: 'no-cache' });
    if (res.ok) manifest = await res.json();
  } catch {}

  const detectedOs = detectVisitorPlatform(
    navigator.userAgent,
    navigator.userAgentData?.platform || navigator.platform || '',
  );

  const osHintEl = document.getElementById('detected-os-hint');
  const primaryBtn = document.getElementById('primary-desktop-download-btn');
  const winCard = document.getElementById('download-card-windows');
  const linuxCard = document.getElementById('download-card-linux');

  const version = manifest?.version || '3.0.0';
  let primaryPlatform = detectedOs === 'linux' ? 'linux' : 'windows';
  if (detectedOs === 'linux') {
    if (osHintEl) osHintEl.textContent = `v${version} · Linux (Debian / Ubuntu) · x64`;
    if (primaryBtn) primaryBtn.textContent = 'Baixar para Linux (.deb)';
    linuxCard?.classList.add('is-recommended');
  } else if (detectedOs === 'windows') {
    if (osHintEl) osHintEl.textContent = `v${version} · Windows 10 / 11 · x64`;
    if (primaryBtn) primaryBtn.textContent = 'Baixar para Windows (.exe)';
    winCard?.classList.add('is-recommended');
  } else {
    if (osHintEl) osHintEl.textContent = `v${version} · Windows e Linux · x64`;
    if (primaryBtn) primaryBtn.textContent = 'Baixar para Windows (.exe)';
    winCard?.classList.add('is-recommended');
  }

  const findArtifactById = (artifactId) => {
    if (!manifest?.platforms) return null;
    for (const [platKey, plat] of Object.entries(manifest.platforms)) {
      const found = (plat.artifacts || []).find((a) => a.id === artifactId);
      if (found) return { platformKey: platKey, platform: plat, artifact: found };
    }
    return null;
  };

  const triggerArtifact = (artifactId) => {
    const match = findArtifactById(artifactId);
    const artifact = match?.artifact || {
      label: 'SouLinker Desktop',
      fileName: artifactId.startsWith('linux') ? 'SouLinker-3.0.0-linux-x64.deb' : 'SouLinker-3.0.0-win-x64-nsis.exe',
    };
    const buildCommand = match?.platform?.buildCommand || (
      artifactId.startsWith('linux') ? 'npm run build:desktop:linux' : 'npm run build:desktop:win'
    );
    const url = buildArtifactDownloadUrl(manifest, artifact);
    if (url) {
      const link = document.createElement('a');
      link.href = url;
      link.download = artifact.fileName || '';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }
    modal?.open({
      label: artifact.label,
      fileName: artifact.fileName,
      buildCommand,
    });
  };

  primaryBtn?.addEventListener('click', () => {
    triggerArtifact(primaryPlatform === 'linux' ? 'linux-deb' : 'win-nsis');
  });

  const artifactBtns = Array.from(document.querySelectorAll('[data-download-artifact]'));
  for (const btn of artifactBtns) {
    btn.addEventListener('click', () => {
      triggerArtifact(btn.dataset.downloadArtifact);
    });
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPortalDownloads);
  } else {
    initPortalDownloads();
  }
}
