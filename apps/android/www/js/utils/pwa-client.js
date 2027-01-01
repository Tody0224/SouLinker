/**
 * SouLinker PWA Client — Service Worker registration, install prompt, iOS guide & offline indicator.
 */

let deferredInstallPrompt = null;

function isStandaloneMode() {
  return window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true
    || document.referrer.startsWith('android-app://');
}

function isIosSafari() {
  const ua = window.navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua)
    || (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
  const isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  return isIos && isSafari;
}

function ensureIosGuideModal() {
  let modal = document.getElementById('sl-ios-install-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'sl-ios-install-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'sl-ios-install-title');
  modal.style.cssText = [
    'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;',
    'padding:20px;background:rgba(6,8,13,0.78);backdrop-filter:blur(8px);',
  ].join('');

  modal.innerHTML = `
    <div style="width:100%;max-width:380px;background:#111520;border:1px solid rgba(148,163,184,0.22);border-radius:16px;padding:20px;color:#edf2f8;font-family:inherit;box-shadow:0 24px 60px rgba(0,0,0,0.55);">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;">
        <h3 id="sl-ios-install-title" style="margin:0;font-size:1.05rem;">Instalar SouLinker no iOS</h3>
        <button type="button" data-close-ios-guide aria-label="Fechar" style="width:36px;height:36px;border-radius:10px;border:1px solid rgba(148,163,184,0.25);background:transparent;color:#edf2f8;cursor:pointer;">✕</button>
      </div>
      <ol style="margin:0 0 16px;padding-left:18px;line-height:1.55;font-size:0.9rem;color:#cbd5e1;">
        <li>Toque no botão <strong>Compartilhar</strong> na barra do Safari.</li>
        <li>Role e selecione <strong>Adicionar à Tela de Início</strong>.</li>
        <li>Confirme tocando em <strong>Adicionar</strong> para abrir em tela cheia.</li>
      </ol>
      <button type="button" data-close-ios-guide style="width:100%;min-height:44px;border-radius:10px;border:none;background:#7c6df0;color:#ffffff;font-weight:600;cursor:pointer;">Entendi</button>
    </div>
  `;

  modal.addEventListener('click', (event) => {
    if (event.target === modal || event.target.closest('[data-close-ios-guide]')) {
      modal.remove();
    }
  });

  document.body.appendChild(modal);
  return modal;
}

function updateInstallButtons() {
  const buttons = document.querySelectorAll('[data-pwa-install-btn]');
  const standalone = isStandaloneMode();
  const canShow = !standalone && (Boolean(deferredInstallPrompt) || isIosSafari());

  for (const btn of buttons) {
    if (standalone) {
      btn.hidden = true;
      btn.classList.add('hidden');
      continue;
    }
    if (canShow) {
      btn.hidden = false;
      btn.classList.remove('hidden');
    } else if (btn.dataset.pwaInstallAlwaysVisible !== 'true') {
      btn.hidden = true;
      btn.classList.add('hidden');
    }
  }
}

function updateOfflineBanners() {
  const offline = !window.navigator.onLine;
  const banners = document.querySelectorAll('[data-offline-banner]');
  for (const banner of banners) {
    banner.hidden = !offline;
    banner.classList.toggle('hidden', !offline);
  }
}

export function initPwaClient() {
  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    });
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    updateInstallButtons();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    updateInstallButtons();
  });

  window.addEventListener('online', updateOfflineBanners);
  window.addEventListener('offline', updateOfflineBanners);

  document.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-pwa-install-btn]');
    if (!btn) return;
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      try {
        await deferredInstallPrompt.userChoice;
      } catch {}
      deferredInstallPrompt = null;
      updateInstallButtons();
      return;
    }
    if (isIosSafari()) {
      ensureIosGuideModal();
    }
  });

  updateInstallButtons();
  updateOfflineBanners();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  initPwaClient();
}
