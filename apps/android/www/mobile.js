import { MgbaBridge } from './js/emulator/mgba-bridge.js';
import { NdsBridge } from './js/emulator/nds-bridge.js';
import { TouchGamepadController } from './js/emulator/touch-gamepad.js';
import { applyUniversalPatch } from './js/emulator/bps-patcher.js';
import {
  SHADER_PRESETS,
  loadSavedShaderId,
  saveShaderId,
  applyDisplayShader,
} from './js/emulator/display-shader.js';
import { SoulLinkSocketClient } from './js/net/socket-client.js';
import { Gen3RomCatalog } from './js/emulator/gen3-rom-parser.js';
import { clearGen3CustomPack, registerGen3CustomPack } from './js/data/routes-gen3.js';
import {
  clearRadarDataPack,
  importRadarDataPack,
} from './js/data/radar-datapack.js';

const STORAGE_SERVER_URL_KEY = 'sl_mobile_server_url';
const STORAGE_PLAYER_NAME_KEY = 'sl_mobile_player_name';
const STORAGE_GAMEPAD_VISIBLE_KEY = 'sl_mobile_gamepad_visible';

const els = {
  romTitle: document.getElementById('m-rom-title'),
  roomMeta: document.getElementById('m-room-meta'),
  quickFfBtn: document.getElementById('m-quick-ff-btn'),
  connBtn: document.getElementById('m-conn-btn'),
  connDot: document.getElementById('m-conn-dot'),
  connLabel: document.getElementById('m-conn-label'),
  gbaContainer: document.getElementById('m-gba-container'),
  ndsContainer: document.getElementById('m-nds-container'),
  gbaCanvas: document.getElementById('gba-screen'),
  ndsTopCanvas: document.getElementById('nds-screen-top'),
  ndsBottomCanvas: document.getElementById('nds-screen-bottom'),
  emptyOverlay: document.getElementById('m-empty-overlay'),
  heroRomBtn: document.getElementById('m-hero-rom-btn'),
  heroPatchBtn: document.getElementById('m-hero-patch-btn'),
  romInput: document.getElementById('m-rom-input'),
  patchInput: document.getElementById('m-patch-input'),
  savInput: document.getElementById('m-sav-input'),
  gamepad: document.getElementById('m-gamepad'),
  consoleLabel: document.getElementById('m-console-label'),
  backdrop: document.getElementById('m-sheet-backdrop'),
  sheets: {
    library: document.getElementById('sheet-library'),
    coop: document.getElementById('sheet-coop'),
    settings: document.getElementById('sheet-settings'),
  },
  dockButtons: Array.from(document.querySelectorAll('[data-dock-tab]')),
  libRomBtn: document.getElementById('m-lib-rom-btn'),
  libPatchBtn: document.getElementById('m-lib-patch-btn'),
  libStatus: document.getElementById('m-lib-status'),
  savImportBtn: document.getElementById('m-sav-import-btn'),
  savExportBtn: document.getElementById('m-sav-export-btn'),
  savEraseBtn: document.getElementById('m-sav-erase-btn'),
  shaderSelect: document.getElementById('m-shader-select'),
  volumeRange: document.getElementById('m-volume-range'),
  volumeLabel: document.getElementById('m-volume-label'),
  onlineToggle: document.getElementById('m-online-toggle'),
  onlineHint: document.getElementById('m-online-hint'),
  playerNameInput: document.getElementById('m-player-name'),
  createRoomBtn: document.getElementById('m-create-room-btn'),
  copyRoomBtn: document.getElementById('m-copy-room-btn'),
  joinForm: document.getElementById('m-join-form'),
  roomCodeInput: document.getElementById('m-room-code-input'),
  playersList: document.getElementById('m-players-list'),
  serverUrlInput: document.getElementById('m-server-url'),
  saveServerBtn: document.getElementById('m-save-server-btn'),
  gamepadToggle: document.getElementById('m-gamepad-toggle'),
  toast: document.getElementById('m-toast'),
};

const state = {
  consoleMode: 'gba', // 'gba' | 'nds'
  romLoaded: false,
  romFile: null,
  rawRomBytes: null,
  fastForward: false,
  onlineEnabled: false,
  room: null,
  activeSheet: null,
  toastTimer: null,
};

let mgba = null;
let nds = null;
let socket = null;

function showToast(message) {
  if (!els.toast) return;
  els.toast.textContent = message;
  els.toast.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 3200);
}

function getActiveBridge() {
  return state.consoleMode === 'nds' ? nds : mgba;
}

function ensureMgba() {
  if (!mgba) {
    mgba = new MgbaBridge(els.gbaCanvas, {
      onFastForwardChange: (speed) => {
        state.fastForward = speed > 1;
        updateFfButton(speed);
      },
    });
  }
  return mgba;
}

function ensureNds() {
  if (!nds) {
    nds = new NdsBridge(els.ndsTopCanvas, els.ndsBottomCanvas, {
      onFastForwardChange: (speed) => {
        state.fastForward = speed > 1;
        updateFfButton(speed);
      },
    });
  }
  return nds;
}

function updateFfButton(speed = 1) {
  const active = Number(speed) > 1;
  els.quickFfBtn.textContent = active ? `${speed}x` : '1x';
  els.quickFfBtn.classList.toggle('active', active);
}

function setConsoleMode(mode) {
  state.consoleMode = mode === 'nds' ? 'nds' : 'gba';
  els.gbaContainer.classList.toggle('hidden', state.consoleMode !== 'gba');
  els.ndsContainer.classList.toggle('hidden', state.consoleMode !== 'nds');
  els.gamepad.dataset.console = state.consoleMode;
  els.consoleLabel.textContent = state.consoleMode === 'nds' ? 'TELA DUPLA' : '32-BIT';
}

function openSheet(name) {
  state.activeSheet = name;
  for (const [key, sheetEl] of Object.entries(els.sheets)) {
    if (!sheetEl) continue;
    sheetEl.classList.toggle('hidden', key !== name);
  }
  const hasSheet = Boolean(name && els.sheets[name]);
  els.backdrop.classList.toggle('hidden', !hasSheet);

  for (const btn of els.dockButtons) {
    const tab = btn.dataset.dockTab;
    const isActive = hasSheet ? tab === name : tab === 'play';
    btn.classList.toggle('active', isActive);
    if (isActive) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }
}

function closeSheets() {
  openSheet(null);
}

function updateConnectionUi(connected) {
  els.connDot.classList.toggle('online', connected);
  els.connDot.classList.toggle('offline', !connected);
  if (!state.onlineEnabled) {
    els.connLabel.textContent = 'Solo';
    els.roomMeta.textContent = 'Modo Solo Offline';
    return;
  }
  if (connected && state.room?.id) {
    els.connLabel.textContent = 'Online';
    els.roomMeta.textContent = `Sala ${state.room.id}`;
  } else if (connected) {
    els.connLabel.textContent = 'Online';
    els.roomMeta.textContent = 'Conectado · Sem sala';
  } else {
    els.connLabel.textContent = 'Offline';
    els.roomMeta.textContent = 'Reconectando...';
  }
}

function renderRoomPlayers() {
  const players = Array.isArray(state.room?.players) ? state.room.players : [];
  els.copyRoomBtn.disabled = !state.room?.id;
  if (!players.length) {
    els.playersList.innerHTML = '<li class="m-player-empty">Nenhuma sala conectada.</li>';
    return;
  }
  els.playersList.innerHTML = players
    .map((p) => {
      const name = String(p.name || 'Jogador').replace(/[<>&"]/g, '');
      const status = p.connected === false ? 'Offline' : 'Online';
      return `<li><strong>${name}</strong><span class="m-mono">${status}</span></li>`;
    })
    .join('');
}

function ensureSocket() {
  if (socket) return socket;
  const savedUrl = localStorage.getItem(STORAGE_SERVER_URL_KEY) || '';
  socket = new SoulLinkSocketClient({
    onConnectionChange: (connected) => {
      updateConnectionUi(connected);
    },
    onRoomState: (room) => {
      state.room = room;
      updateConnectionUi(Boolean(socket?.connected));
      renderRoomPlayers();
    },
    onError: (message) => {
      showToast(message || 'Erro de conexão com a sala.');
    },
  }, { serverUrl: savedUrl });
  return socket;
}

function hydrateGbaWorldData(romBytes, romName = '') {
  clearGen3CustomPack();
  clearRadarDataPack();
  if (!romBytes || romBytes.length < 192) return;
  try {
    const catalog = new Gen3RomCatalog(romBytes, romName);
    if (
      Object.keys(catalog.routeNamesById || {}).length > 0 ||
      Object.keys(catalog.speciesNamesByNational || {}).length > 0
    ) {
      registerGen3CustomPack({
        name: romName || 'ROM Local',
        routes: catalog.routeNamesById || {},
        species: catalog.speciesNamesByNational || {},
      });
    }
    if (catalog.worldRadar?.maps && Object.keys(catalog.worldRadar.maps).length > 0) {
      importRadarDataPack(catalog.worldRadar);
    }
    catalog.dispose();
  } catch {}
}

async function handleRomFile(file) {
  if (!file) return;
  const lower = file.name.toLowerCase();
  const isNds = lower.endsWith('.nds');
  const isGba = lower.endsWith('.gba');
  if (!isNds && !isGba) {
    showToast('Selecione um arquivo .gba ou .nds válido.');
    return;
  }

  try {
    const buffer = await file.arrayBuffer();
    const rawBytes = new Uint8Array(buffer);
    state.romFile = file;
    state.rawRomBytes = rawBytes;

    if (isNds) {
      if (mgba && typeof mgba.pause === 'function') mgba.pause();
      setConsoleMode('nds');
      clearGen3CustomPack();
      clearRadarDataPack();
      const bridge = ensureNds();
      await bridge.loadRomFile(file, null, rawBytes);
    } else {
      if (nds && typeof nds.stopSafely === 'function') nds.stopSafely();
      setConsoleMode('gba');
      const bridge = ensureMgba();
      await bridge.loadRomFile(file, rawBytes, { cleanBaseBytes: rawBytes });
      hydrateGbaWorldData(rawBytes, file.name);
    }

    state.romLoaded = true;
    els.emptyOverlay.classList.add('hidden');
    els.romTitle.textContent = file.name.replace(/\.(gba|nds)$/i, '');
    els.libStatus.textContent = `Carregado: ${file.name} (${(rawBytes.length / (1024 * 1024)).toFixed(1)} MB)`;
    applyDisplayShader(loadSavedShaderId(), { consoleMode: state.consoleMode });
    closeSheets();
    showToast(`ROM carregada: ${file.name}`);
  } catch (err) {
    showToast(err?.message || 'Falha ao carregar ROM.');
  }
}

async function handlePatchFile(file) {
  if (!file) return;
  if (!state.romLoaded || !state.rawRomBytes || !state.romFile) {
    showToast('Carregue uma ROM (.gba ou .nds) antes de aplicar um patch.');
    return;
  }

  try {
    const patchBytes = new Uint8Array(await file.arrayBuffer());
    const result = applyUniversalPatch(state.rawRomBytes, patchBytes, {
      fileName: file.name,
      verifySourceCrc: true,
    });
    const patchedBytes = result.bytes;
    const patchedFile = new File([patchedBytes], state.romFile.name, { type: 'application/octet-stream' });

    if (state.consoleMode === 'nds') {
      const bridge = ensureNds();
      await bridge.loadRomFile(patchedFile, null, patchedBytes);
    } else {
      const bridge = ensureMgba();
      await bridge.loadRomFile(patchedFile, patchedBytes, { cleanBaseBytes: state.rawRomBytes });
      hydrateGbaWorldData(patchedBytes, state.romFile.name);
    }

    els.libStatus.textContent = `ROM + Patch (${result.format.toUpperCase()}): ${file.name}`;
    closeSheets();
    showToast(`Patch ${result.format.toUpperCase()} aplicado com sucesso!`);
  } catch (err) {
    showToast(err?.message || 'Erro ao aplicar patch .bps / .ips.');
  }
}

function initControls() {
  new TouchGamepadController(els.gamepad, {
    onPress: (btnId) => {
      const bridge = getActiveBridge();
      if (bridge && typeof bridge.pressButton === 'function') {
        bridge.pressButton(btnId);
      }
    },
    onRelease: (btnId) => {
      const bridge = getActiveBridge();
      if (bridge && typeof bridge.releaseButton === 'function') {
        bridge.releaseButton(btnId);
      }
    },
  });

  // Dock navigation
  for (const btn of els.dockButtons) {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.dockTab;
      if (tab === 'play' || state.activeSheet === tab) {
        closeSheets();
      } else {
        openSheet(tab);
      }
    });
  }

  els.backdrop.addEventListener('click', closeSheets);
  for (const closeBtn of document.querySelectorAll('[data-close-sheet]')) {
    closeBtn.addEventListener('click', closeSheets);
  }

  els.connBtn.addEventListener('click', () => openSheet('coop'));

  // Fast Forward toggle
  els.quickFfBtn.addEventListener('click', () => {
    const bridge = getActiveBridge();
    if (!bridge || !state.romLoaded) {
      showToast('Carregue uma ROM primeiro.');
      return;
    }
    const nextSpeed = state.fastForward ? 1 : 3;
    if (typeof bridge.setFastForward === 'function') {
      bridge.setFastForward(nextSpeed);
    }
    state.fastForward = nextSpeed > 1;
    updateFfButton(nextSpeed);
  });

  // ROM & Patch pickers
  const triggerRom = () => els.romInput.click();
  const triggerPatch = () => els.patchInput.click();
  els.heroRomBtn.addEventListener('click', triggerRom);
  els.heroPatchBtn.addEventListener('click', triggerPatch);
  els.libRomBtn.addEventListener('click', triggerRom);
  els.libPatchBtn.addEventListener('click', triggerPatch);

  els.romInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    handleRomFile(file);
  });

  els.patchInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    handlePatchFile(file);
  });

  // Save management
  els.savImportBtn.addEventListener('click', () => {
    if (!state.romLoaded) return showToast('Carregue uma ROM primeiro.');
    els.savInput.click();
  });

  els.savInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const bridge = getActiveBridge();
      if (bridge && typeof bridge.importSaveFile === 'function') {
        await bridge.importSaveFile(file);
        showToast('Save importado com sucesso!');
      }
    } catch (err) {
      showToast(err?.message || 'Erro ao importar save.');
    }
  });

  els.savExportBtn.addEventListener('click', () => {
    const bridge = getActiveBridge();
    if (!bridge || !state.romLoaded) return showToast('Carregue uma ROM primeiro.');
    if (typeof bridge.exportSaveFile === 'function') {
      bridge.exportSaveFile();
      showToast('Download do save iniciado.');
    }
  });

  els.savEraseBtn.addEventListener('click', async () => {
    const bridge = getActiveBridge();
    if (!bridge || !state.romLoaded) return showToast('Carregue uma ROM primeiro.');
    if (typeof bridge.eraseSaveData === 'function') {
      await bridge.eraseSaveData({ reloadRom: true });
      showToast('Save apagado e ROM reiniciada.');
    }
  });

  // Shaders
  const savedShader = loadSavedShaderId();
  els.shaderSelect.innerHTML = SHADER_PRESETS
    .map((preset) => `<option value="${preset.id}"${preset.id === savedShader ? ' selected' : ''}>${preset.label}</option>`)
    .join('');

  els.shaderSelect.addEventListener('change', () => {
    const id = els.shaderSelect.value;
    saveShaderId(id);
    applyDisplayShader(id, { consoleMode: state.consoleMode });
    showToast('Filtro de vídeo atualizado.');
  });

  // Volume
  els.volumeRange.addEventListener('input', () => {
    const pct = Number(els.volumeRange.value);
    els.volumeLabel.textContent = `${pct}%`;
    const bridge = getActiveBridge();
    if (bridge && typeof bridge.setVolume === 'function') {
      bridge.setVolume(pct / 100);
    }
  });

  // Online / Co-op
  const savedName = localStorage.getItem(STORAGE_PLAYER_NAME_KEY);
  if (savedName) els.playerNameInput.value = savedName;

  els.playerNameInput.addEventListener('change', () => {
    localStorage.setItem(STORAGE_PLAYER_NAME_KEY, els.playerNameInput.value.trim() || 'Jogador');
  });

  els.onlineToggle.addEventListener('change', () => {
    state.onlineEnabled = els.onlineToggle.checked;
    if (state.onlineEnabled) {
      els.onlineHint.textContent = 'Conectando ao servidor cooperativo configurado...';
      const client = ensureSocket();
      client.connect();
    } else {
      state.room = null;
      if (socket) socket.disconnect();
      els.onlineHint.textContent = 'Desativado: jogue 100% offline sem conexão de rede.';
      renderRoomPlayers();
      updateConnectionUi(false);
    }
  });

  els.createRoomBtn.addEventListener('click', () => {
    if (!state.onlineEnabled) {
      els.onlineToggle.checked = true;
      els.onlineToggle.dispatchEvent(new Event('change'));
    }
    const client = ensureSocket();
    const playerName = els.playerNameInput.value.trim() || 'Jogador';
    localStorage.setItem(STORAGE_PLAYER_NAME_KEY, playerName);
    const payload = {
      type: 'JOIN_ROOM',
      mode: 'create',
      playerName,
      console: state.consoleMode,
      format: 'coop2_story',
      gameVersion: state.consoleMode === 'nds' ? 'bw1' : 'emerald',
    };
    if (client.connected) {
      client.send(payload);
    } else {
      client.lastJoinPayload = payload;
      client.connect();
    }
    showToast('Solicitando criação da sala...');
  });

  els.copyRoomBtn.addEventListener('click', async () => {
    if (!state.room?.id) return;
    try {
      await navigator.clipboard.writeText(state.room.id);
      showToast(`Código copiado: ${state.room.id}`);
    } catch {
      showToast(`Código da sala: ${state.room.id}`);
    }
  });

  els.joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = els.roomCodeInput.value.trim().toUpperCase();
    if (!code) return showToast('Digite o código da sala.');
    if (!state.onlineEnabled) {
      els.onlineToggle.checked = true;
      els.onlineToggle.dispatchEvent(new Event('change'));
    }
    const client = ensureSocket();
    const playerName = els.playerNameInput.value.trim() || 'Jogador';
    localStorage.setItem(STORAGE_PLAYER_NAME_KEY, playerName);
    const payload = {
      type: 'JOIN_ROOM',
      mode: 'join',
      roomId: code,
      playerName,
    };
    if (client.connected) {
      client.send(payload);
    } else {
      client.lastJoinPayload = payload;
      client.connect();
    }
    showToast(`Entrando na sala ${code}...`);
  });

  // Ajustes (Server URL + Gamepad visibility)
  els.serverUrlInput.value = localStorage.getItem(STORAGE_SERVER_URL_KEY) || '';
  els.saveServerBtn.addEventListener('click', () => {
    const val = els.serverUrlInput.value.trim();
    localStorage.setItem(STORAGE_SERVER_URL_KEY, val);
    if (socket) socket.setServerUrl(val);
    showToast(val ? 'Servidor personalizado salvo.' : 'Servidor padrão restaurado.');
  });

  const savedGamepadVisible = localStorage.getItem(STORAGE_GAMEPAD_VISIBLE_KEY);
  if (savedGamepadVisible === '0') {
    els.gamepadToggle.checked = false;
    els.gamepad.classList.add('hidden');
  }
  els.gamepadToggle.addEventListener('change', () => {
    const show = els.gamepadToggle.checked;
    els.gamepad.classList.toggle('hidden', !show);
    localStorage.setItem(STORAGE_GAMEPAD_VISIBLE_KEY, show ? '1' : '0');
  });

  updateConnectionUi(false);
}

initControls();
