import {
  clearGen3CustomPack,
  getRoutesForGame,
  getSpeciesName,
  mapCoordsToRouteId,
  registerGen3CustomPack
} from './data/routes-gen3.js';
import {
  FIRERED_SECTION_ITEMS,
  clearRadarDataPack,
  formatRelativeItemPosition,
  getFireRedLocationItems,
  importRadarDataPack
} from './data/firered-map-items.js';
import {
  buildGen5SpriteSvg,
  getGen5Routes,
  getGen5SpeciesName,
  isNdsGameVersion
} from './data/routes-gen5.js';
import { GBA_BUTTON_LIST, MgbaBridge } from './emulator/mgba-bridge.js';
import { LinkCableSyncController } from './emulator/link-cable-sync.js';
import { Link4HostController } from './emulator/link4-host.js';
import { Link4GuestController } from './emulator/link4-guest.js';
import { loadGuestSaveFromStorage } from './emulator/link4-protocol.js';
import {
  SLNET_PKT,
  SouLinkerNetBridge,
  decodeBase64Bytes,
  encodeBase64Bytes
} from './emulator/soulinker-net-bridge.js';
import { applyUniversalPatch } from './emulator/bps-patcher.js';
import { NDS_BUTTON_LIST, NdsBridge } from './emulator/nds-bridge.js';
import { Gen3MemoryMonitor } from './emulator/gen3-memory.js';
import { Gen5MemoryMonitor } from './emulator/gen5-memory.js';
import { Gen3RomCatalog, buildFallbackSpriteSvg, isQuetzalRom } from './emulator/gen3-rom-parser.js';
import { CoopOverworldOverlay } from './emulator/coop-overlay.js';
import { TouchGamepadController } from './emulator/touch-gamepad.js';
import { GamepadController } from './emulator/gamepad-controller.js';
import { applyDisplayShader } from './emulator/display-shader.js';
import {
  buildRandomizedGen5Routes,
  normalizeRandomizerConfig,
  randomizeGbaRom,
  randomizeNdsRom
} from './emulator/rom-randomizer.js';
import {
  buildCoopMergedParty,
  buildSlNetBattleJoinPacket,
  bytesToHex,
  extractCoopBattleResults,
  extractSlNetPartnerUpdates,
  hexToBytes,
  mergeStoryProgressFlags
} from './emulator/gen3-coop-battle.js';
import { SoulLinkSocketClient } from './net/socket-client.js';
import { SessionAuditTracker } from './utils/session-audit.js';
import { applyStaticTranslations, getStoredLang, setStoredLang, translate } from './utils/i18n.js';
import { loadCachedRom, saveCachedRom } from './utils/rom-cache.js';

const COOP_FORMATS = new Set(['coop2_story', 'coop2', 'coop3', 'coop4']);
const STORAGE_NDS_LAYOUT_KEY = 'sl_nds_layout_v1';
const STORAGE_TOUCH_PAD_HIDDEN_KEY = 'sl_touch_pad_hidden_v1';
const STORAGE_MY_ROOMS_KEY = 'sl_my_rooms_v1';

const CONSOLE_CARTRIDGES = {
  gba: [
    { value: 'emerald', label: 'Perfil 32-bit A (Padrão)' },
    { value: 'firered', label: 'Perfil 32-bit B (Co-op / Link)' }
  ],
  nds: [
    { value: 'bw', label: 'Perfil Tela Dupla A' },
    { value: 'b2w2', label: 'Perfil Tela Dupla B' }
  ]
};

const GAME_VERSION_LABELS = {
  emerald: 'Perfil 32-bit A',
  firered: 'Perfil 32-bit B',
  bw: 'Tela Dupla A',
  b2w2: 'Tela Dupla B'
};

function isCoopFormatId(fmt) {
  return COOP_FORMATS.has(fmt);
}

const RULE_LABELS = [
  { key: 'forceSetMode', title: 'Modo SET Obrigatório', desc: 'Mantém o estilo de batalha em SET automaticamente.' },
  { key: 'noItemsInBattle', title: 'Sem Itens da Mochila em Batalha', desc: 'Monitora itens da mochila em combate (itens equipados liberados).' },
  { key: 'permadeathSyncRelease', title: 'Morte = Release Vinculado', desc: 'HP zerado exige Release de todos os companheiros vinculados naquela área.' },
  { key: 'autoRelease', defaultValue: false, title: 'Release Automático (Você e Dupla)', desc: 'Quando um companheiro morre, libera automaticamente o seu e o vinculado da dupla.' },
  { key: 'resetSaveOnDefeat', defaultValue: false, title: 'Derrota = Reset Automático do Save', desc: 'Se toda a equipe desmaiar em batalha, apaga o save e reinicia o jogo automaticamente.' },
  { key: 'syncNicknames', title: 'Apelidos Sincronizados', desc: 'Replica automaticamente o apelido entre parceiros vinculados.', coopDesc: 'Replica automaticamente o apelido entre os jogadores da sala.' },
  { key: 'firstEncounterOnly', title: '1º Encontro por Área', desc: 'Falhar na captura bloqueia a área para o time inteiro.', coopDesc: 'Falhar na captura bloqueia a área para toda a dupla.' },
  { key: 'dupesClause', title: 'Sem Repetidos', desc: 'Sinaliza espécies repetidas dentro do mesmo time.', coopDesc: 'Sinaliza espécies repetidas dentro da sala.' }
];

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function uint8ToBase64(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return '';
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8(b64) {
  if (typeof b64 !== 'string' || !b64) return null;
  try {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

class SoulLinkApp {
  constructor() {
    this._basePlayerId = localStorage.getItem('sl_player_id') || `trainer-${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem('sl_player_id', this._basePlayerId);
    const tabStoredId = sessionStorage.getItem('sl_tab_player_id');
    this.playerId = tabStoredId || this._basePlayerId;
    this._isSecondaryTab = Boolean(tabStoredId && tabStoredId !== this._basePlayerId);
    this._selectedLinkPartnerId = '';
    this._tabChannel = null;

    this.room = null;
    this.lastRoomId = null;
    this.lang = getStoredLang();
    this._autoRomRestoreKey = '';
    this._autoRomRestoring = false;
    this.sessionAuditTracker = new SessionAuditTracker();
    this._sessionAuditLog = [];
    this._pendingAuditJoinMode = 'rejoin';
    this.routeFilter = 'CURRENT';
    this.routeSearch = '';
    this.expandAllRoutes = false;
    this.currentRouteId = null;
    this.activeRightTab = 'teams';
    this.itemsFilter = 'all';
    this.itemsManualSection = '';
    this.itemsSelectedKey = '';
    this.lastPartySignature = '';
    this.lastPoseSignature = '';
    this.lastPoseSentAt = 0;
    this.listeningButtonId = null;

    this.romCatalog = null;
    this.romLoaded = false;
    this.ndsRomLoaded = false;
    this.activeConsole = 'gba'; // 'gba' | 'nds'
    this.activeShaderId = 'raw';
    this.colorCorrectionEnabled = false;
    this.ndsLayout = localStorage.getItem(STORAGE_NDS_LAYOUT_KEY) === 'side-by-side' ? 'side-by-side' : 'vertical';
    this.touchPadHidden = localStorage.getItem(STORAGE_TOUCH_PAD_HIDDEN_KEY) === '1';
    this.localPose = null;
    this.partnerStates = new Map();
    this.routeMethodTabs = new Map();
    this._gen5RandRoutesCache = { key: '', routes: null };
    this._confirmCallback = null;
    this._isResettingSaveOnDefeat = false;
    this._pendingAutoReleases = [];
    this._lastRandomizerSig = '';
    this._coopStreamTimer = null;
    this._coopStreamSeq = 0;
    this._coopCaptureCanvas = null;
    this._coopCaptureCtx = null;
    this._coopRemoteHeldButtons = new Set();
    this._coopGuestStreaming = false;
    this._lastDoubleBattleActive = false;
    this._coopGuestTopImg = new Image();
    this._coopGuestBottomImg = new Image();
    this._linkStartTimer = null;
    this._linkPendingSessionId = '';
    this.partnerRawParty = null;
    this._lastRawPartySig = '';
    this._lastStoryProgressSig = '';
    this._coopSquadArmed = false;
    this._coopBattleManifest = null;
    this._coopBattleSummary = null;
    this._coopBattleActiveAsLeader = false;
    this._coopBattleActiveAsPartner = false;
    this._coopBattleLoopTimer = null;
    this._coopBattleTurnTracker = {};
    this._coopBattleTurnSlot = -1;
    this._coopBattleImg = new Image();
    this._coopBattleCtx = null;
    this._coopBattleSeq = 0;
    this._slNetPendingLeaderStart = null;
    this._slNetBattleManifest = null;
    this._slNetBattleLatestPartnerSlots = new Map();
    this._coopBattleIsSlNet = false;
    this._coopBattleLeftPlayerId = '';
    this._coopBattleRightPlayerId = '';
    this._coopBattleImg.onload = () => {
      const battleCanvas = document.getElementById('coop-battle-screen');
      if (!battleCanvas || !this._coopBattleActiveAsPartner) return;
      if (!this._coopBattleCtx) {
        this._coopBattleCtx = battleCanvas.getContext('2d');
      }
      if (!this._coopBattleCtx) return;
      this._coopBattleCtx.imageSmoothingEnabled = false;
      this._coopBattleCtx.drawImage(this._coopBattleImg, 0, 0, battleCanvas.width || 240, battleCanvas.height || 160);
    };
    this._reapplyingRandomizer = false;
    this._editFormDirty = false;
    this._editSaveTimer = null;

    // Fallback offline silencioso para sprites extraídos localmente da ROM
    document.addEventListener(
      'error',
      (e) => {
        const img = e.target;
        if (img && img.tagName === 'IMG' && img.dataset?.fallback) {
          const fb = img.dataset.fallback;
          delete img.dataset.fallback;
          if (img.src !== fb) img.src = fb;
        }
      },
      true
    );

    const params = new URLSearchParams(window.location.search);
    this.autoStart = params.get('autostart') === '1';

    const savedName = localStorage.getItem('sl_player_name');
    const savedRoom = localStorage.getItem('sl_last_room');
    const savedFormat = localStorage.getItem('sl_last_format');
    const savedGameVersion = localStorage.getItem('sl_game_version');
    const savedConsole = localStorage.getItem('sl_last_console') || (isNdsGameVersion(savedGameVersion) ? 'nds' : 'gba');
    const savedTeam = localStorage.getItem('sl_last_team');

    this.lobbyMode = 'create';
    this.pendingLobbySubmit = false;
    this.pendingEnterRoomCode = '';
    this.lastRoomJoinPassword = sessionStorage.getItem('sl_tab_room_password') || '';
    this._autoRejoinAttempted = false;
    this.myRooms = this.loadCachedMyRooms();

    if (!this._getAutoRejoinRoomId()) {
      document.getElementById('lobby-modal')?.classList.remove('hidden');
    }

    if (savedName) {
      const joinNameEl = document.getElementById('input-player-name');
      const createNameEl = document.getElementById('create-player-name');
      if (joinNameEl) joinNameEl.value = savedName;
      if (createNameEl) createNameEl.value = savedName;
    }
    if (savedRoom && !/^[0-9a-f]{16}$/i.test(savedRoom)) {
      const roomInput = document.getElementById('input-room-id');
      if (roomInput) roomInput.value = savedRoom;
    }
    if (savedFormat && document.querySelector(`#input-format option[value="${savedFormat}"]`)) {
      document.getElementById('input-format').value = savedFormat;
    }
    this.setLobbyConsole(savedConsole, savedGameVersion);
    if (savedTeam) {
      const teamEl = document.getElementById('input-team');
      if (teamEl) teamEl.value = savedTeam;
    }
    this.setLobbyMode('create');
    this.renderMyRoomsList();

    this.canvas = document.getElementById('gba-screen');
    this.overlayCanvas = document.getElementById('coop-overlay');
    this.coopOverlay = new CoopOverworldOverlay(this.overlayCanvas);
    this.coopOverlay.start();

    this.bridge = new MgbaBridge(this.canvas, {
      onFastForwardChange: (speed) => this.updateFastForwardUi(speed),
      onVolumeChange: (volume, muted) => this.updateVolumeUi(volume, muted),
      onKeymapChange: () => {}
    });
    this.linkSync = new LinkCableSyncController({
      applyButton: (slot, btn, state) => this.bridge.sendRemoteButtonToPlayer(slot, btn, state),
      sendInput: (evt) => {
        if (this.socket?.connected) {
          this.socket.send({ type: 'LINK_INPUT', ...evt });
        }
      },
      sendFrameSync: (evt) => {
        if (this.socket?.connected) {
          this.socket.send({ type: 'LINK_FRAME_SYNC', ...evt });
        }
      },
      setTargetFps: (fps) => this.bridge.setLinkTargetFps(fps),
      onPauseForCatchup: () => {
        if (this.bridge.linkCableActive) this.bridge.pause({ releaseButtons: false });
      },
      onResumeFromCatchup: () => {
        if (this.bridge.linkCableActive) this.bridge.resume();
      },
      onCatchupChange: () => {
        this.updateCoopHudStatus();
        if (this.bridge.linkCableActive) this.renderRightPanel();
      },
      onLateInput: ({ count }) => {
        if (count === 1) {
          this.updateCoopHudStatus();
          if (this.bridge.linkCableActive) this.renderRightPanel();
        }
      }
    });
    this.link4Host = new Link4HostController();
    this.link4Guest = new Link4GuestController();
    this._link4GuestSavedBytes = false;
    this.monitor = new Gen3MemoryMonitor(this.bridge, 'emerald');

    this.ndsBridge = new NdsBridge(
      document.getElementById('nds-screen-top'),
      document.getElementById('nds-screen-bottom'),
      {
        onFastForwardChange: (speed) => this.updateFastForwardUi(speed),
        onVolumeChange: (volume, muted) => this.updateVolumeUi(volume, muted),
        onKeymapChange: () => {},
        onPauseChange: (paused) => this.updateNdsPauseUi(paused),
        onTouchRipple: (pctX, pctY) => this.triggerNdsTouchRipple(pctX, pctY),
        onStatusChange: (text) => this.updateNdsLoadingStatus(text)
      }
    );
    this.gen5Monitor = new Gen5MemoryMonitor(this.ndsBridge, 'bw');

    this.socket = new SoulLinkSocketClient({
      onConnectionChange: (ok, state) => {
        this.updateConnBadge(ok, state);
        if (ok) {
          this.requestMyRooms();
        }
        if (ok && !this.room) {
          const r = this._getAutoRejoinRoomId();
          const n = localStorage.getItem('sl_player_name') || 'Treinador';
          const f = localStorage.getItem('sl_last_format') || 'coop2_story';
          const g = localStorage.getItem('sl_game_version') || 'emerald';
          const c = localStorage.getItem('sl_last_console') || (isNdsGameVersion(g) ? 'nds' : 'gba');
          const t = localStorage.getItem('sl_last_team') || 'A';
          if (r) {
            this._autoRejoinAttempted = true;
            const joinPayload = {
              type: 'JOIN_ROOM',
              playerId: this.playerId,
              playerName: n,
              roomId: r,
              password: this.lastRoomJoinPassword || '',
              console: c,
              format: f,
              gameVersion: g,
              rules: {}
            };
            if (!isCoopFormatId(f)) {
              joinPayload.team = t;
            }
            this.socket.send(joinPayload);
            document.getElementById('lobby-modal')?.classList.add('hidden');
          } else {
            document.getElementById('lobby-modal')?.classList.remove('hidden');
          }
        }
      },
      onRoomState: (room, evt) => this.handleRoomState(room, evt),
      onPartnerPos: (msg) => this.handlePartnerPos(msg),
      onPartnerLeft: (msg) => this.handlePartnerLeft(msg),
      onEnforceNickname: (cmd) => this.handleEnforceNickname(cmd),
      onMandatoryRelease: (cmd) => this.handleMandatoryRelease(cmd),
      onMyRoomsList: (roomsList) => this.handleMyRoomsList(roomsList),
      onRoomDeleted: (msg) => this.handleRoomDeleted(msg),
      onCoopFrame: (msg) => this.handleCoopFrame(msg),
      onCoopStreamEnded: () => this.handleCoopStreamEnded(),
      onCoopRemoteInput: (msg) => this.handleCoopRemoteInput(msg),
      onCoopRemoteTouch: (msg) => this.handleCoopRemoteTouch(msg),
      onCoopReleaseAll: () => this.handleCoopReleaseAll(),
      onPartnerPartySync: (msg) => this.handlePartnerPartySync(msg),
      onCoopStoryProgress: (msg) => this.handleCoopStoryProgress(msg),
      onCoopBattleArmed: (msg) => this.handleCoopBattleArmed(msg),
      onCoopBattleStarted: (msg) => this.handleCoopBattleStarted(msg),
      onCoopBattleTurnUpdate: (msg) => this.handleCoopBattleTurnUpdate(msg),
      onCoopBattleFrame: (msg) => this.handleCoopBattleFrame(msg),
      onCoopBattleRemoteInput: (msg) => this.handleCoopBattleRemoteInput(msg),
      onCoopBattleSyncBack: (msg) => this.handleCoopBattleSyncBack(msg),
      onLinkSessionStart: (msg) => this.handleLinkSessionStart(msg),
      onLinkSessionEnded: (msg) => this.handleLinkSessionEnded(msg),
      onLinkRemoteInput: (msg) => this.handleLinkRemoteInput(msg),
      onLinkRemoteFrameSync: (msg) => this.handleLinkRemoteFrameSync(msg),
      onLink4HostStart: (msg) => this.handleLink4HostStart(msg),
      onLink4GuestJoined: (msg) => this.handleLink4GuestJoined(msg),
      onLink4SessionEnded: (msg) => this.handleLink4SessionEnded(msg),
      onLink4GuestLeft: (msg) => this.handleLink4GuestLeft(msg),
      onLink4RtcOffer: (msg) => this.handleLink4RtcOffer(msg),
      onLink4RtcAnswer: (msg) => this.handleLink4RtcAnswer(msg),
      onLink4RtcIce: (msg) => this.handleLink4RtcIce(msg),
      onLink4RemoteInput: (msg) => this.handleLink4RemoteInput(msg),
      onLink4Frame: (msg) => this.handleLink4Frame(msg),
      onLink4SaveReceived: (msg) => this.handleLink4SaveReceived(msg),
      onSlNetPose: (msg) => {
        if (this.slNetBridge && typeof msg?.pose === 'string') {
          this.slNetBridge.receivePartnerPose(decodeBase64Bytes(msg.pose));
        }
      },
      onSlNetPkt: (msg) => {
        if (!this.slNetBridge || typeof msg?.pkt !== 'string') return;
        const raw = decodeBase64Bytes(msg.pkt);
        if (!raw || raw.length < 4) return;
        const pktType = raw[0];
        if (
          this.isGbaDualStoryCoop() &&
          (this._coopBattleActiveAsLeader ||
            this._coopBattleActiveAsPartner ||
            this._slNetPendingLeaderStart ||
            (this.partnerRawParty?.slots?.length > 0 &&
              (pktType === SLNET_PKT.BATTLE_WAIT_OPEN ||
                pktType === SLNET_PKT.BATTLE_JOIN ||
                pktType === SLNET_PKT.BATTLE_ACTION ||
                pktType === SLNET_PKT.BATTLE_SWITCH_IN)))
        ) {
          return;
        }
        this.slNetBridge.receivePartnerPacket(raw);
      },
      onError: (msg, code) => {
        if (
          code === 'LINK_ROM_MISMATCH' ||
          code === 'LINK_ROM_REQUIRED' ||
          code === 'LINK_SAVE_TOO_LARGE' ||
          code === 'LINK_BUSY' ||
          code === 'LINK4_BUSY' ||
          code === 'LINK4_SAVE_TOO_LARGE' ||
          code === 'LINK4_FULL' ||
          code === 'LINK4_NEED_PLAYERS' ||
          code === 'HOST_ONLY'
        ) {
          this.showToast(msg, 'danger');
          this.renderRightPanel();
          return;
        }
        if (code === 'BAD_PASSWORD' && this.pendingEnterRoomCode) {
          const codeToFill = this.pendingEnterRoomCode;
          this.pendingEnterRoomCode = '';
          this.pendingLobbySubmit = false;
          this.setLobbyMode('join');
          const roomInput = document.getElementById('input-room-id');
          if (roomInput) roomInput.value = codeToFill;
          this.setLobbyError(msg);
          document.getElementById('lobby-modal')?.classList.remove('hidden');
          return;
        }
        this.pendingEnterRoomCode = '';
        if (this.pendingLobbySubmit || code === 'ROOM_NOT_FOUND' || code === 'BAD_PASSWORD' || code === 'ROOM_CODE_REQUIRED' || code === 'NOT_HOST') {
          this.pendingLobbySubmit = false;
          if (this._editSaveTimer) {
            clearTimeout(this._editSaveTimer);
            this._editSaveTimer = null;
          }
          const saveBtn = document.getElementById('edit-save-btn');
          if (saveBtn) {
            saveBtn.disabled = !this.getMe()?.isHost;
            saveBtn.textContent = 'Salvar Alterações';
          }
          if (code === 'ROOM_NOT_FOUND') {
            if (this._autoRejoinAttempted) {
              localStorage.removeItem('sl_last_room');
              sessionStorage.removeItem('sl_tab_room_id');
              sessionStorage.removeItem('sl_tab_room_password');
            }
            this.requestMyRooms();
          }
          this._autoRejoinAttempted = false;
          this.setLobbyError(msg);
          document.getElementById('lobby-modal')?.classList.remove('hidden');
          return;
        }
        this.showToast(msg, 'danger');
      }
    });

    this.touchGamepad = new TouchGamepadController(document.getElementById('touch-gamepad'), {
      onPress: (btnId) => this.getActiveBridge()?.pressButton(btnId),
      onRelease: (btnId) => this.getActiveBridge()?.releaseButton(btnId)
    });

    this.bindUiEvents();
    this.applyLanguage(this.lang, { rerender: false });
    this.applyNdsLayout(this.ndsLayout);
    this.applyShader(this.activeShaderId, { persist: false });
    this.applyTouchPadVisibility(this.touchPadHidden, { save: false });
    this.applyConsoleMode(this._getAutoRejoinRoomId() ? savedConsole : 'gba');
    this.updateLobbyFormatVisibility();
    this.updateRoutePanelVisibility(false);
    this.updateFastForwardUi(1);
    this.updateVolumeUi(this.bridge.volume, this.bridge.muted);
    this.cachedBadges = 0;
    this.lastSoloPosePollAt = 0;
    this._routeNameMapCache = new Map();
    this._gen5SpeciesListCache = null;
    this._initTabIdentityAndConnect();

    this.slNetBridge = new SouLinkerNetBridge({
      bridge: this.bridge,
      onSendPose: (poseBytes) => {
        if (!this.room || !this.socket?.connected) return;
        this.socket.send({
          type: 'SLNET_POSE',
          pose: encodeBase64Bytes(poseBytes)
        });
      },
      onSendPacket: (framedBytes) => {
        if (!this.room || !this.socket?.connected || !framedBytes || framedBytes.length < 4) return;
        const pktType = framedBytes[0];
        if (this.isGbaDualStoryCoop()) {
          if (pktType === SLNET_PKT.BATTLE_WAIT_OPEN && !this._coopBattleActiveAsLeader && !this._coopBattleActiveAsPartner) {
            if (this._tryInterceptSlNetWaitOpen(framedBytes)) {
              return;
            }
          }
          if (
            (this._coopBattleActiveAsLeader && this._coopBattleIsSlNet) ||
            this._slNetPendingLeaderStart
          ) {
            if (
              pktType === SLNET_PKT.BATTLE_WAIT_OPEN ||
              pktType === SLNET_PKT.BATTLE_JOIN ||
              pktType === SLNET_PKT.BATTLE_ACTION ||
              pktType === SLNET_PKT.BATTLE_SWITCH_IN ||
              pktType === SLNET_PKT.BATTLE_END
            ) {
              return;
            }
          }
        }
        this.socket.send({
          type: 'SLNET_PKT',
          pkt: encodeBase64Bytes(framedBytes)
        });
      },
      onStatusChange: ({ detected }) => {
        if (detected) {
          this.monitor.setGameVersion('firered_slnet');
          this.bridge.preferredGameVersion = 'firered_slnet';
          this.syncCoopOverlayVisibility();
          this.renderRightPanel();
          this._syncLocalRawPartyToServer();
          this._syncLocalStoryProgressToServer();
          this.showToast('Protocolo Co-op (SLNET) detectado! Sincronia em tempo real ativa.', 'info');
        }
      }
    });

    this._pollRamTimer = setInterval(() => this.pollRam(), 750);
    this._pollPoseTimer = setInterval(() => this.pollCoopPose(), 100);
    this._pollSlNetTimer = setInterval(() => this.tickSlNetBridge(), 16);

    this._initGamepadController();
    this._initDesktopIntegration();

    window.addEventListener('pagehide', () => this.dispose());
  }

  _tryInterceptSlNetWaitOpen(framedBytes) {
    if (!this.isGbaDualStoryCoop() || !this.bridge?.isReady()) return false;
    if (this._coopBattleActiveAsLeader || this._coopBattleActiveAsPartner) return true;
    if (this.room?.storyCoop?.activeBattle && this.room.storyCoop.activeBattle.leaderId !== this.playerId) {
      return true;
    }

    const partnerOnline = (this.room?.players || []).some((p) => p.id !== this.playerId && p.connected);
    if (!partnerOnline || !this.partnerRawParty?.slots?.length) return false;

    const rawLocal = this.monitor.readRawParty();
    if (!rawLocal?.slots?.length) return false;

    const battleKind = framedBytes.length > 4 ? framedBytes[4] : 0;
    const trainerId = framedBytes.length >= 10 ? (framedBytes[8] | (framedBytes[9] << 8)) : 0;

    const me = this.getMe();
    const hostPlayer = (this.room?.players || []).find((p) => p.isHost) || me;
    const guestPlayer = (this.room?.players || []).find((p) => !p.isHost) || {
      id: this.partnerRawParty.playerId,
      name: this.partnerRawParty.playerName
    };
    const leftPlayerId = hostPlayer?.id || this.playerId;
    const rightPlayerId = guestPlayer?.id || this.partnerRawParty.playerId || '';

    const joinBuilt = buildSlNetBattleJoinPacket({
      partySlots: this.partnerRawParty.slots,
      localOtId: rawLocal.trainerId,
      partnerName: this.partnerRawParty.playerName,
      trainerId
    });
    if (!joinBuilt) return false;

    const healthyLocal = rawLocal.slots.filter((s) => s.hp > 0);
    const faintedLocal = rawLocal.slots.filter((s) => s.hp <= 0);
    const localSummary = [...healthyLocal, ...faintedLocal].slice(0, 3).map((m) => ({
      pid: m.pid,
      speciesId: m.speciesId,
      speciesName: m.speciesName,
      nickname: m.nickname,
      level: m.level,
      hp: m.hp,
      maxHp: m.maxHp
    }));

    this.monitor.setInjectedPartnerPids(joinBuilt.injectedPartnerPids);
    this._slNetBattleManifest = {
      entries: joinBuilt.entries,
      injectedPartnerPids: joinBuilt.injectedPartnerPids
    };
    this._slNetBattleLatestPartnerSlots = new Map();
    this._slNetPendingLeaderStart = {
      battleKind,
      trainerId,
      leftPlayerId,
      rightPlayerId,
      summary: {
        leaderMons: localSummary,
        partnerMons: joinBuilt.summaryMons
      },
      createdAt: Date.now()
    };

    this.slNetBridge.injectLocalRxPacket(joinBuilt.framedBytes);
    return true;
  }

  tickSlNetBridge() {
    if (!this.slNetBridge || this.isNdsMode() || this.isLink4Active() || this.bridge?.linkCableActive) return;
    if (!this.bridge?.romLoaded || this.bridge.mode !== 'WASM') return;
    if (this.isGbaDualStoryCoop() && this._coopBattleActiveAsPartner) return;

    const me = this.getMe();
    const partners = (this.room?.players || []).filter((p) => p.id !== this.playerId && p.connected);
    this.slNetBridge.setLinkState({
      connected: Boolean(this.socket?.connected && this.room),
      localSlot: me?.isHost ? 0 : 1,
      partnerOnline: partners.length > 0,
      skipWrite: true
    });
    this.slNetBridge.tick();

    if (!this.isGbaDualStoryCoop()) return;

    if (this._slNetPendingLeaderStart) {
      if (this.slNetBridge.isInCoopBattle() && !this._coopBattleActiveAsLeader) {
        const pending = this._slNetPendingLeaderStart;
        this._slNetPendingLeaderStart = null;
        this.slNetBridge.setSingleTruthBattle(true);
        this._startGbaCoopBattleAsLeader({
          slNet: true,
          leftPlayerId: pending.leftPlayerId,
          rightPlayerId: pending.rightPlayerId,
          summary: pending.summary
        });
      } else if (this.slNetBridge.localState === 0 && Date.now() - this._slNetPendingLeaderStart.createdAt > 1800) {
        this._slNetPendingLeaderStart = null;
        this._slNetBattleManifest = null;
        this._slNetBattleLatestPartnerSlots.clear();
        this.monitor.setInjectedPartnerPids([]);
      }
    } else if (this._coopBattleActiveAsLeader && this._coopBattleIsSlNet && !this.slNetBridge.isInCoopBattle()) {
      this._finishGbaCoopBattleAsLeader({ aborted: false });
      this.slNetBridge.setSingleTruthBattle(false);
    }
  }

  _getAutoRejoinRoomId() {
    const tabRoom = sessionStorage.getItem('sl_tab_room_id') || '';
    if (tabRoom) return tabRoom;
    if (this._isSecondaryTab) return '';
    return localStorage.getItem('sl_last_room') || (this.autoStart ? 'emerald-coop' : '');
  }

  _initTabIdentityAndConnect() {
    const startSocket = () => {
      sessionStorage.setItem('sl_tab_player_id', this.playerId);
      if (!this._getAutoRejoinRoomId() && !this.room) {
        document.getElementById('lobby-modal')?.classList.remove('hidden');
      }
      if (this._tabChannel) {
        this._tabChannel.onmessage = (ev) => {
          const data = ev.data;
          if (data?.type === 'WHO_HAS_ID' && data.id === this.playerId && data.nonce !== this._tabNonce) {
            this._tabChannel?.postMessage({ type: 'ID_IN_USE', id: this.playerId, nonce: data.nonce });
          }
        };
      }
      this.socket.connect();
    };

    if (typeof BroadcastChannel === 'undefined') {
      startSocket();
      return;
    }

    try {
      this._tabChannel = new BroadcastChannel('soullink-tab-presence');
    } catch {
      startSocket();
      return;
    }

    // Aba já possui identidade própria (ex.: recarregar F5 mantém o mesmo jogador e sala)
    if (sessionStorage.getItem('sl_tab_player_id')) {
      this._tabNonce = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      startSocket();
      return;
    }

    // Aba nova: verifica rapidamente se outra aba já usa o mesmo identificador local
    // para que duas abas no mesmo navegador entrem como jogadores separados no Co-op.
    const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this._tabNonce = nonce;
    let settled = false;
    const finish = (collision) => {
      if (settled) return;
      settled = true;
      if (collision) {
        this.playerId = `trainer-${Math.random().toString(36).slice(2, 8)}`;
        this._isSecondaryTab = true;
      }
      startSocket();
    };

    this._tabChannel.onmessage = (ev) => {
      const data = ev.data;
      if (data?.type === 'ID_IN_USE' && data.id === this._basePlayerId && data.nonce === nonce) {
        finish(true);
      } else if (data?.type === 'WHO_HAS_ID' && data.id === this.playerId && data.nonce !== nonce) {
        this._tabChannel?.postMessage({ type: 'ID_IN_USE', id: this.playerId, nonce: data.nonce });
      }
    };
    this._tabChannel.postMessage({ type: 'WHO_HAS_ID', id: this._basePlayerId, nonce });
    setTimeout(() => finish(false), 90);
  }

  dispose() {
    if (this._pollRamTimer) {
      clearInterval(this._pollRamTimer);
      this._pollRamTimer = null;
    }
    if (this._pollPoseTimer) {
      clearInterval(this._pollPoseTimer);
      this._pollPoseTimer = null;
    }
    if (this._pollSlNetTimer) {
      clearInterval(this._pollSlNetTimer);
      this._pollSlNetTimer = null;
    }
    if (this._desktopSaveSyncTimer) {
      clearInterval(this._desktopSaveSyncTimer);
      this._desktopSaveSyncTimer = null;
    }
    this._syncCurrentSaveToDesktopFolder({ silent: true });
    this._cleanupGbaCoopBattleLocal({ restoreParty: true, notify: false });
    this._stopStoryCoopStream({ notify: false });
    this.handleCoopReleaseAll();
    this.touchGamepad?.dispose();
    this.gamepadController?.dispose();
    this.coopOverlay?.stop();
    try { this._tabChannel?.close(); } catch {}
    this._tabChannel = null;
    this.bridge?.stopMainLoopSafely();
    this.ndsBridge?.dispose();
    this.romCatalog?.dispose();
    this.partnerStates.clear();
  }

  _initGamepadController() {
    const updateStatusText = (id) => {
      const note = document.getElementById('gamepad-status-note');
      if (!note) return;
      note.textContent = id
        ? `Controle USB/Bluetooth ativo: ${id}`
        : 'Controle USB/Bluetooth: nenhum conectado (conecte qualquer gamepad para jogar automaticamente).';
    };

    this.gamepadController = new GamepadController({
      onPress: (btn) => {
        if (!this.romLoaded) return;
        const bridge = this.getActiveBridge();
        if (bridge && typeof bridge.pressButton === 'function') {
          bridge.pressButton(btn);
        }
      },
      onRelease: (btn) => {
        const bridge = this.getActiveBridge();
        if (bridge && typeof bridge.releaseButton === 'function') {
          bridge.releaseButton(btn);
        }
      },
      onFastForwardChange: (active) => {
        if (!this.romLoaded) return;
        const bridge = this.getActiveBridge();
        if (bridge && typeof bridge.setFastForward === 'function') {
          bridge.setFastForward(active ? 3 : 1);
        }
      },
      onConnectionChange: ({ connected, id }) => {
        updateStatusText(connected ? id : '');
        this.showToast(
          connected ? `Controle conectado: ${id}` : 'Controle desconectado.',
          'info'
        );
      }
    });

    updateStatusText(this.gamepadController.getActiveGamepadName());
  }

  _initDesktopIntegration() {
    const api = typeof window !== 'undefined' ? window.soulinkerDesktop : null;
    if (!api) return;

    const openSavesBtn = document.getElementById('desktop-open-saves-btn');
    const serverMenuBtn = document.getElementById('desktop-server-btn');
    const checkUpdateBtn = document.getElementById('desktop-check-update-btn');
    const fullscreenBtn = document.getElementById('desktop-fullscreen-btn');
    const serverBar = document.getElementById('desktop-server-bar');
    const serverInput = document.getElementById('desktop-server-url-input');
    const serverSaveBtn = document.getElementById('desktop-server-save-btn');

    openSavesBtn?.classList.remove('hidden');
    serverMenuBtn?.classList.remove('hidden');
    checkUpdateBtn?.classList.remove('hidden');
    fullscreenBtn?.classList.remove('hidden');
    serverBar?.classList.remove('hidden');

    const focusServerConfig = () => {
      document.getElementById('tools-dropdown-menu')?.classList.add('hidden');
      document.getElementById('lobby-modal')?.classList.remove('hidden');
      serverBar?.classList.remove('hidden');
      setTimeout(() => serverInput?.focus(), 60);
    };

    const applySavedServerUrl = (rawUrl) => {
      const clean = String(rawUrl || '').trim();
      if (serverInput) serverInput.value = clean;
      try {
        if (clean) {
          localStorage.setItem('soulinker_coop_server_url', clean);
        } else {
          localStorage.removeItem('soulinker_coop_server_url');
        }
      } catch {}
      this.socket?.setServerUrl?.(clean);
      this._refreshDesktopServerStatus();
    };

    // Carrega o endereço salvo no app Desktop e tenta conectar ao servidor Co-op remoto.
    if (typeof api.getServerUrl === 'function') {
      api
        .getServerUrl()
        .then((savedUrl) => {
          const fallback = (() => {
            try { return localStorage.getItem('soulinker_coop_server_url') || ''; } catch { return ''; }
          })();
          const resolved = String(savedUrl || fallback || '').trim();
          if (resolved) {
            applySavedServerUrl(resolved);
          } else {
            this._refreshDesktopServerStatus();
          }
        })
        .catch(() => this._refreshDesktopServerStatus());
    }

    const submitServerConfig = async () => {
      const raw = String(serverInput?.value || '').trim();
      this.setLobbyError('');
      try {
        const res = typeof api.setServerUrl === 'function' ? await api.setServerUrl(raw) : { ok: true, url: raw };
        if (!res?.ok) {
          this.setLobbyError(res?.error || 'Endereço de servidor inválido.');
          return;
        }
        applySavedServerUrl(res.url || '');
        if (res.url) {
          this.showToast('Conectando ao servidor Co-op...', 'info');
        } else {
          this.showToast('Servidor Co-op removido.', 'info');
        }
      } catch {
        this.setLobbyError('Não foi possível salvar o endereço do servidor.');
      }
    };

    serverSaveBtn?.addEventListener('click', submitServerConfig);
    serverInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitServerConfig();
      }
    });

    serverMenuBtn?.addEventListener('click', focusServerConfig);
    api.onServerConfigRequested?.(focusServerConfig);

    checkUpdateBtn?.addEventListener('click', () => {
      document.getElementById('tools-dropdown-menu')?.classList.add('hidden');
      api.checkForUpdates?.().catch?.(() => {});
    });

    // Banner discreto de atualização automática
    const updateBanner = document.getElementById('desktop-update-banner');
    const updateText = document.getElementById('desktop-update-text');
    const updateActionBtn = document.getElementById('desktop-update-action-btn');
    const updateDismissBtn = document.getElementById('desktop-update-dismiss-btn');
    let pendingManualUpdateUrl = '';
    let pendingCanInstall = false;

    updateDismissBtn?.addEventListener('click', () => {
      updateBanner?.classList.add('hidden');
    });

    updateActionBtn?.addEventListener('click', () => {
      if (pendingCanInstall) {
        api.installUpdate?.().catch?.(() => {});
      } else if (pendingManualUpdateUrl) {
        api.openExternal?.(pendingManualUpdateUrl).catch?.(() => {});
      }
    });

    api.onUpdateStatus?.((payload) => {
      if (!updateBanner || !updateText || !updateActionBtn || !payload) return;
      if (payload.status === 'downloading') {
        pendingCanInstall = false;
        pendingManualUpdateUrl = '';
        updateText.textContent = `Baixando atualização (${payload.percent || 0}%)...`;
        updateActionBtn.classList.add('hidden');
        updateBanner.classList.remove('hidden');
      } else if (payload.status === 'downloaded') {
        pendingCanInstall = true;
        pendingManualUpdateUrl = '';
        updateText.textContent = `Atualização ${payload.version ? `v${payload.version} ` : ''}pronta.`;
        updateActionBtn.textContent = 'Reiniciar e atualizar';
        updateActionBtn.classList.remove('hidden');
        updateBanner.classList.remove('hidden');
      } else if (payload.status === 'manual-available') {
        pendingCanInstall = false;
        pendingManualUpdateUrl = payload.url || '';
        updateText.textContent = `Nova versão v${payload.version} disponível.`;
        updateActionBtn.textContent = 'Baixar';
        updateActionBtn.classList.remove('hidden');
        updateBanner.classList.remove('hidden');
      }
    });

    openSavesBtn?.addEventListener('click', async () => {
      document.getElementById('tools-dropdown-menu')?.classList.add('hidden');
      try {
        await api.openSavesFolder();
      } catch {
        this.showToast('Não foi possível abrir a pasta de saves.', 'warning');
      }
    });

    fullscreenBtn?.addEventListener('click', async () => {
      document.getElementById('tools-dropdown-menu')?.classList.add('hidden');
      try {
        await api.toggleFullscreen();
      } catch {}
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'F11') {
        e.preventDefault();
        api.toggleFullscreen?.().catch?.(() => {});
      }
    });

    this._lastDesktopSaveDigest = '';
    this._desktopSaveSyncTimer = setInterval(() => {
      this._syncCurrentSaveToDesktopFolder({ silent: true });
    }, 15000);
  }

  _refreshDesktopServerStatus(connState) {
    const statusEl = document.getElementById('desktop-server-status');
    if (!statusEl) return;
    const state = connState || this.socket?.connectionState || 'offline';
    if (this.socket?.connected || state === 'online') {
      statusEl.textContent = 'Conectado';
      statusEl.className = 'desktop-server-status is-online';
    } else if (state === 'unconfigured') {
      statusEl.textContent = 'Não configurado';
      statusEl.className = 'desktop-server-status is-offline';
    } else {
      statusEl.textContent = 'Sem conexão';
      statusEl.className = 'desktop-server-status is-offline';
    }
  }

  async _syncCurrentSaveToDesktopFolder({ silent = true } = {}) {
    const api = typeof window !== 'undefined' ? window.soulinkerDesktop : null;
    if (!api || !this.romLoaded || this.isNdsMode()) return false;
    try {
      const current = this.bridge?.readCurrentSaveBytes?.();
      if (!current || !current.bytes?.length) return false;
      const digest = `${current.savName}:${current.bytes.length}:${current.bytes[0]}:${current.bytes[current.bytes.length - 1]}`;
      if (silent && digest === this._lastDesktopSaveDigest) return false;
      const res = await api.writeSaveFile(current.savName, Array.from(current.bytes));
      if (res?.ok) {
        this._lastDesktopSaveDigest = digest;
        if (!silent) {
          this.showToast(`Save sincronizado na pasta local (${current.savName}).`, 'info');
        }
        return true;
      }
    } catch {}
    return false;
  }

  isMobileViewport() {
    return window.matchMedia('(max-width: 900px), (hover: none) and (pointer: coarse)').matches;
  }

  syncMobileBackdrop() {
    const body = document.body;
    const anyOpen =
      body.classList.contains('mobile-chrome-open') ||
      body.classList.contains('mobile-left-open') ||
      body.classList.contains('mobile-right-open');

    const backdrop = document.getElementById('mobile-drawer-backdrop');
    if (backdrop) {
      backdrop.classList.toggle('hidden', !anyOpen);
      backdrop.setAttribute('aria-hidden', anyOpen ? 'false' : 'true');
    }

    const fab = document.getElementById('mobile-menu-fab');
    if (fab) {
      fab.setAttribute('aria-expanded', body.classList.contains('mobile-chrome-open') ? 'true' : 'false');
    }
  }

  closeAllMobileOverlays() {
    document.body.classList.remove('mobile-chrome-open', 'mobile-left-open', 'mobile-right-open');
    document.getElementById('tools-dropdown-menu')?.classList.add('hidden');
    this.syncMobileBackdrop();
  }

  toggleMobileChrome(force) {
    const body = document.body;
    const shouldOpen = typeof force === 'boolean' ? force : !body.classList.contains('mobile-chrome-open');
    if (shouldOpen) {
      body.classList.remove('mobile-left-open', 'mobile-right-open');
      body.classList.add('mobile-chrome-open');
      this.touchGamepad?.releaseAll();
    } else {
      body.classList.remove('mobile-chrome-open');
      document.getElementById('tools-dropdown-menu')?.classList.add('hidden');
    }
    this.syncMobileBackdrop();
  }

  openMobileDrawer(side) {
    const body = document.body;
    const targetClass = side === 'left' ? 'mobile-left-open' : 'mobile-right-open';
    const otherClass = side === 'left' ? 'mobile-right-open' : 'mobile-left-open';
    const isAlreadyOpen = body.classList.contains(targetClass);

    body.classList.remove('mobile-chrome-open', otherClass);
    document.getElementById('tools-dropdown-menu')?.classList.add('hidden');

    if (isAlreadyOpen) {
      body.classList.remove(targetClass);
    } else {
      body.classList.add(targetClass);
      this.touchGamepad?.releaseAll();
    }
    this.syncMobileBackdrop();
  }

  applyTouchPadVisibility(hidden, { save = true } = {}) {
    this.touchPadHidden = Boolean(hidden);
    document.body.classList.toggle('touch-pad-hidden', this.touchPadHidden);
    if (this.touchPadHidden) {
      this.touchGamepad?.releaseAll();
    }
    if (save) {
      try {
        localStorage.setItem(STORAGE_TOUCH_PAD_HIDDEN_KEY, this.touchPadHidden ? '1' : '0');
      } catch {}
    }
    const btn = document.getElementById('toggle-touch-pad-btn');
    if (btn) {
      btn.textContent = this.touchPadHidden ? 'Pad: Off' : 'Pad: On';
      btn.classList.toggle('active', !this.touchPadHidden);
    }
  }

  isNdsMode() {
    return this.activeConsole === 'nds';
  }

  getActiveBridge() {
    return this.isNdsMode() ? this.ndsBridge : this.bridge;
  }

  getActiveButtonList() {
    return this.isNdsMode() ? NDS_BUTTON_LIST : GBA_BUTTON_LIST;
  }

  setLobbyConsole(consoleType, preferredGame = null) {
    const normalized = consoleType === 'nds' ? 'nds' : 'gba';
    const hiddenInput = document.getElementById('input-console');
    if (hiddenInput) hiddenInput.value = normalized;

    document.querySelectorAll('#lobby-console-switch .console-seg-btn').forEach((btn) => {
      const active = btn.dataset.console === normalized;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    });

    const gameSelect = document.getElementById('input-game-version');
    if (gameSelect) {
      const options = CONSOLE_CARTRIDGES[normalized];
      gameSelect.innerHTML = options
        .map((opt) => `<option value="${opt.value}">${escapeHtml(opt.label)}</option>`)
        .join('');
      const hasPreferred = preferredGame && options.some((opt) => opt.value === preferredGame);
      gameSelect.value = hasPreferred ? preferredGame : options[0].value;
    }
  }

  applyConsoleMode(consoleType) {
    const isNds = consoleType === 'nds';
    const nextConsole = isNds ? 'nds' : 'gba';
    const prevConsole = this.activeConsole;
    this.activeConsole = nextConsole;

    if (prevConsole !== nextConsole) {
      if (isNds && this.romLoaded) {
        this.bridge?.releaseSession();
        this.romCatalog?.dispose();
        this.romCatalog = null;
        this.monitor?.setRomCatalog(null);
        this.romLoaded = false;
        document.getElementById('rom-overlay')?.classList.remove('hidden');
        document.getElementById('power-led')?.classList.remove('active');
      } else if (!isNds && this.ndsRomLoaded) {
        this.ndsBridge?.releaseSession();
        this.ndsRomLoaded = false;
        document.getElementById('nds-rom-overlay')?.classList.remove('hidden');
        document.getElementById('nds-power-led')?.classList.remove('active');
      }
    }

    if (this.bridge) {
      this.bridge.keyboardActive = !isNds;
      if (isNds && this.bridge.fastForwardSpeed > 1) {
        this.bridge.setFastForward(1);
      }
    }
    if (this.ndsBridge) {
      this.ndsBridge.keyboardActive = isNds;
      if (!isNds && this.ndsBridge.fastForwardSpeed > 1) {
        this.ndsBridge.setFastForward(1);
      }
    }

    document.getElementById('gba-shell')?.classList.toggle('hidden', isNds);
    document.getElementById('nds-shell')?.classList.toggle('hidden', !isNds);
    document.getElementById('touch-gamepad')?.setAttribute('data-console', isNds ? 'nds' : 'gba');
    this.touchGamepad?.releaseAll();

    document.getElementById('ff-control-group')?.classList.remove('hidden');
    this.syncCoopOverlayVisibility();
    document.getElementById('nds-layout-btn')?.classList.toggle('hidden', !isNds);
    document.getElementById('nds-pause-btn')?.classList.toggle('hidden', !isNds);

    const searchInput = document.getElementById('route-search');
    if (searchInput) {
      searchInput.placeholder = 'Buscar rota...';
      searchInput.classList.toggle('hidden', this.routeFilter !== 'ALL');
    }

    const statusPill = document.getElementById('rom-status-pill');
    if (statusPill) {
      if (isNds) {
        statusPill.textContent = this.ndsRomLoaded
          ? (this.ndsBridge?.romHeader?.gameName || this.ndsBridge?.romName?.replace(/\.nds$/i, '') || 'Dual-Screen')
          : 'Nenhum jogo';
      } else if (!this.romLoaded) {
        statusPill.textContent = 'Nenhum jogo';
      }
    }

    if (isNds) {
      const sourceCaption = document.getElementById('rom-source-caption');
      if (sourceCaption) {
        sourceCaption.textContent = '';
        sourceCaption.classList.add('hidden');
      }
    }
    this.applyShader(this.activeShaderId, { persist: false });
  }

  applyNdsLayout(layout) {
    const normalized = layout === 'side-by-side' ? 'side-by-side' : 'vertical';
    this.ndsLayout = normalized;
    try {
      localStorage.setItem(STORAGE_NDS_LAYOUT_KEY, normalized);
    } catch {}
    const shell = document.getElementById('nds-shell');
    if (shell) shell.dataset.layout = normalized;
    const btn = document.getElementById('nds-layout-btn');
    if (btn) {
      btn.textContent = normalized === 'side-by-side' ? 'Layout: Lado a Lado' : 'Layout: Vertical';
    }
  }

  applyShader() {
    const preset = applyDisplayShader('raw', {
      consoleMode: this.activeConsole
    });
    this.activeShaderId = 'raw';
    this.colorCorrectionEnabled = false;
    return preset;
  }

  updateRandomizerUiNotes() {
    const rand = this.room?.randomizer;
    const parts = [];
    if (rand?.wildEncounters !== false) parts.push('Selvagens');
    if (rand?.trainers !== false) parts.push('Treinadores');
    if (!this.isNdsMode() && rand?.starters !== false) parts.push('Iniciais');
    if (rand?.banLegendaries) parts.push('Sem lendários');
    const text = rand?.enabled
      ? `Randomizer ativo${rand.seed ? ` · Seed: ${rand.seed}` : ''}${parts.length ? ` · ${parts.join(' · ')}` : ''}`
      : '';
    for (const id of ['gba-randomizer-note', 'nds-randomizer-note']) {
      const el = document.getElementById(id);
      if (!el) continue;
      if (text) {
        el.textContent = text;
        el.classList.remove('hidden');
      } else {
        el.textContent = '';
        el.classList.add('hidden');
      }
    }
  }

  updateNdsPauseUi(paused) {
    const btn = document.getElementById('nds-pause-btn');
    if (!btn) return;
    btn.textContent = paused ? 'Retomar' : 'Pausar';
    btn.classList.toggle('active', paused);
  }

  updateNdsLoadingStatus(text) {
    const el = document.getElementById('nds-loading-status');
    if (!el) return;
    if (text) {
      el.textContent = text;
      el.classList.remove('hidden');
    } else {
      el.textContent = '';
      el.classList.add('hidden');
    }
  }

  triggerNdsTouchRipple(pctX, pctY) {
    const ripple = document.getElementById('nds-touch-ripple');
    if (!ripple) return;
    ripple.style.left = `${pctX.toFixed(1)}%`;
    ripple.style.top = `${pctY.toFixed(1)}%`;
    ripple.classList.remove('active');
    void ripple.offsetWidth;
    ripple.classList.add('active');
  }

  isRoomCoop() {
    return Boolean(this.room?.isCoop || this.room?.formatMeta?.isCoop || isCoopFormatId(this.room?.format));
  }

  isStoryCoopRoom() {
    return Boolean(this.room && (this.room.format === 'coop2_story' || this.room.formatMeta?.isStoryCoop));
  }

  isGbaDualStoryCoop() {
    return this.isStoryCoopRoom() && !this.isNdsMode();
  }

  isSharedSaveStoryCoop() {
    return this.isStoryCoopRoom() && this.isNdsMode();
  }

  isStoryCoopHost() {
    return this.isSharedSaveStoryCoop() && Boolean(this.getMe()?.isHost);
  }

  isStoryCoopGuest() {
    return this.isSharedSaveStoryCoop() && Boolean(this.getMe()) && !this.getMe()?.isHost;
  }

  getRoomLinkCable() {
    return this.room?.linkCable || this.room?.storyCoop?.linkCable || null;
  }

  getRoomLink4() {
    return this.room?.link4 || null;
  }

  isLink4Active() {
    return Boolean(this.link4Host?.active || this.link4Guest?.active);
  }

  shouldAllowCoopOverlay() {
    if (this.isNdsMode()) return false;
    if (this.isRoomCoop()) return false;
    if (this.bridge?.linkCableActive || this.isLink4Active()) return false;
    if (this.slNetBridge?.detected) return false;
    if (this.romCatalog?.header?.isQuetzal) return false;
    return true;
  }

  syncCoopOverlayVisibility() {
    const allowed = this.shouldAllowCoopOverlay();
    const btn = document.getElementById('toggle-coop-overlay-btn');
    if (btn) {
      btn.classList.toggle('hidden', !allowed);
      if (!allowed) {
        btn.classList.remove('active');
        btn.textContent = 'Parceiro: Oculto';
      }
    }
    if (!allowed && this.coopOverlay) {
      this.coopOverlay.setEnabled(false);
      this.coopOverlay.clearPartners();
    }
  }

  canLocalControlStoryCoop() {
    if (!this.isSharedSaveStoryCoop()) return true;
    const sc = this.room?.storyCoop;
    if (!sc || sc.controlMode === 'shared') return true;
    return sc.activeControllerId === this.playerId;
  }

  getActiveRouteBag() {
    if (!this.room) return {};
    if (this.isRoomCoop()) {
      return this.room.routes || {};
    }
    const me = this.getMe();
    const myTeam = me?.team || this.room.formatMeta?.teams?.[0] || 'A';
    return this.room.teamRoutes?.[myTeam] || {};
  }

  updateLobbyFormatVisibility() {
    const formatSelect = document.getElementById('input-format');
    const teamField = document.getElementById('lobby-team-field');
    const cartridgeField = document.getElementById('lobby-cartridge-field');
    if (!formatSelect || !teamField) return;

    const isCoop = isCoopFormatId(formatSelect.value);
    teamField.classList.toggle('hidden', isCoop);
    if (cartridgeField) {
      cartridgeField.classList.toggle('full-span', isCoop);
    }
  }

  setLobbyError(message = '') {
    const banner = document.getElementById('lobby-error-banner');
    if (!banner) return;
    const text = String(message || '').trim();
    if (!text) {
      banner.textContent = '';
      banner.classList.add('hidden');
    } else {
      banner.textContent = text;
      banner.classList.remove('hidden');
    }
  }

  t(key, vars = null) {
    return translate(key, this.lang, vars);
  }

  applyLanguage(lang, { rerender = true } = {}) {
    this.lang = setStoredLang(lang);
    applyStaticTranslations(document, this.lang);

    const langBtn = document.getElementById('lang-toggle-btn');
    if (langBtn) {
      langBtn.textContent = this.lang === 'en' ? 'EN' : 'PT-BR';
      langBtn.setAttribute('aria-pressed', this.lang === 'en' ? 'true' : 'false');
    }

    const rightGroupBtn = document.getElementById('right-tab-group-btn');
    if (rightGroupBtn) {
      rightGroupBtn.textContent = this.isRoomCoop() ? this.t('rightTabCoop') : this.t('rightTabTeams');
    }

    const coopToggleBtn = document.getElementById('toggle-coop-overlay-btn');
    if (coopToggleBtn) {
      coopToggleBtn.textContent = this.coopOverlay?.enabled ? this.t('partnerVisible') : this.t('partnerHidden');
    }

    this.setLobbyMode(this.lobbyMode || 'create');
    this._updateStoryCoopRomOverlays();

    const roomTitleEl = document.getElementById('header-room-title');
    if (roomTitleEl && !this.room) {
      roomTitleEl.textContent = this.t('noRoom');
    }
    const statusPill = document.getElementById('rom-status-pill');
    if (statusPill && !this.romLoaded && !this.ndsRomLoaded) {
      statusPill.textContent = this.t('noGame');
    }

    if (rerender && this.room) {
      this.renderRouteMonitor();
      this.renderRightPanel();
    }
  }

  setLobbyMode(mode) {
    const hasRoom = Boolean(this.room);
    const next = mode === 'edit' && !hasRoom
      ? 'create'
      : (['create', 'join', 'my-rooms', 'edit'].includes(mode) ? mode : 'create');
    this.lobbyMode = next;
    this.setLobbyError('');

    const titles = {
      create: this.t('lobbyCreateTitle'),
      join: this.t('lobbyJoinTitle'),
      'my-rooms': this.t('lobbyMyRoomsTitle'),
      edit: this.t('lobbyEditTitle')
    };
    const titleEl = document.getElementById('lobby-modal-title');
    if (titleEl) titleEl.textContent = titles[next];

    document.querySelectorAll('#lobby-mode-tabs .lobby-mode-btn').forEach((btn) => {
      const btnMode = btn.dataset.lobbyMode;
      const isEdit = btnMode === 'edit';
      btn.disabled = isEdit && !hasRoom;
      btn.title = isEdit && !hasRoom ? 'Entre ou crie uma sala primeiro' : '';
      const active = btnMode === next;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    document.querySelectorAll('#lobby-modal .lobby-view').forEach((view) => {
      view.classList.toggle('hidden', view.dataset.lobbyView !== next);
    });

    if (next === 'edit' && hasRoom) {
      this._editFormDirty = false;
      this.populateEditRoomForm({ force: true });
    } else if (next === 'my-rooms') {
      this.renderMyRoomsList();
      this.requestMyRooms();
    } else if (next === 'create') {
      this.updateLobbyFormatVisibility();
    }
  }

  loadCachedMyRooms() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_MY_ROOMS_KEY) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((r) => r && typeof r === 'object' && typeof r.roomCode === 'string' && r.roomCode.trim())
        .map((r) => ({
          id: String(r.id || ''),
          roomCode: String(r.roomCode).trim(),
          console: r.console === 'nds' ? 'nds' : 'gba',
          gameVersion: String(r.gameVersion || 'emerald'),
          format: String(r.format || 'coop2_story'),
          formatLabel: String(r.formatLabel || ''),
          isCoop: Boolean(r.isCoop),
          hasPassword: Boolean(r.hasPassword),
          randomizerEnabled: Boolean(r.randomizerEnabled),
          randomizerSeed: String(r.randomizerSeed || ''),
          playersCount: Number(r.playersCount) || 1,
          connectedCount: Number(r.connectedCount) || 0,
          maxPlayers: Number(r.maxPlayers) || 2,
          lastActivityAt: Number(r.lastActivityAt) || Date.now()
        }));
    } catch {
      return [];
    }
  }

  saveCachedMyRooms() {
    try {
      localStorage.setItem(STORAGE_MY_ROOMS_KEY, JSON.stringify(this.myRooms.slice(0, 50)));
    } catch {}
  }

  requestMyRooms() {
    if (this.socket?.connected) {
      this.socket.send({
        type: 'LIST_MY_ROOMS',
        playerId: this.playerId
      });
    }
  }

  handleMyRoomsList(serverRooms) {
    this.myRooms = Array.isArray(serverRooms) ? serverRooms : [];
    this.saveCachedMyRooms();
    this.renderMyRoomsList();
  }

  handleRoomDeleted(msg) {
    const deletedId = String(msg?.roomId || '');
    const deletedCode = String(msg?.roomCode || '');
    this.myRooms = this.myRooms.filter((r) => r.id !== deletedId && r.roomCode !== deletedCode);
    this.saveCachedMyRooms();

    const wasCurrent = Boolean(
      this.room && ((deletedId && this.room.id === deletedId) || (deletedCode && this.room.roomCode === deletedCode))
    );

    if (wasCurrent) {
      this.room = null;
      this.lastRoomId = null;
      this.socket.lastJoinPayload = null;
      this.lastRoomJoinPassword = '';
      this.pendingLobbySubmit = false;
      this.pendingEnterRoomCode = '';
      this.partnerStates.clear();
      this.coopOverlay?.clearPartners();

      const savedLastRoom = localStorage.getItem('sl_last_room');
      if (savedLastRoom && (savedLastRoom === deletedCode || savedLastRoom === deletedId)) {
        localStorage.removeItem('sl_last_room');
      }
      sessionStorage.removeItem('sl_tab_room_id');
      sessionStorage.removeItem('sl_tab_room_password');

      const headerTitle = document.getElementById('header-room-title');
      if (headerTitle) headerTitle.textContent = 'Sem Sala';
      const headerFormat = document.getElementById('header-format-badge');
      if (headerFormat) headerFormat.textContent = 'Modo Cooperativo';
      document.getElementById('header-team-badge')?.classList.add('hidden');
      document.getElementById('header-team-sep')?.classList.add('hidden');
      const rightContent = document.getElementById('right-panel-content');
      if (rightContent) rightContent.innerHTML = '';
      this.updateRoutePanelVisibility(false);
      this.updateRandomizerUiNotes();

      document.getElementById('close-lobby-btn')?.classList.add('hidden');
      const editTabBtn = document.querySelector('#lobby-mode-tabs .lobby-mode-btn[data-lobby-mode="edit"]');
      if (editTabBtn) {
        editTabBtn.disabled = true;
        editTabBtn.title = 'Entre ou crie uma sala primeiro';
      }

      this.setLobbyMode(this.myRooms.length > 0 ? 'my-rooms' : 'create');
      document.getElementById('lobby-modal')?.classList.remove('hidden');
    } else {
      this.renderMyRoomsList();
    }

    this.showToast(`Sala ${deletedCode || ''} apagada.`.trim(), 'info');
  }

  enterMyRoom(roomCode) {
    const cleanCode = String(roomCode || '').trim().toUpperCase();
    if (!cleanCode) return;
    if (!this.socket?.connected) {
      this.setLobbyError('Aguarde a conexão para entrar na sala.');
      return;
    }

    const playerName =
      (document.getElementById('input-player-name')?.value ||
        document.getElementById('create-player-name')?.value ||
        localStorage.getItem('sl_player_name') ||
        'Treinador').trim() || 'Treinador';

    localStorage.setItem('sl_player_name', playerName);
    if (!/^[0-9a-f]{16}$/i.test(cleanCode)) {
      localStorage.setItem('sl_last_room', cleanCode);
    }

    this.setLobbyError('');
    this.pendingEnterRoomCode = cleanCode;
    this.pendingLobbySubmit = true;
    this.socket.send({
      type: 'JOIN_ROOM',
      mode: 'join',
      playerId: this.playerId,
      playerName,
      roomId: cleanCode,
      password: ''
    });
  }

  deleteMyRoom(roomId, roomCode) {
    if (!roomId && !roomCode) return;
    if (!this.socket?.connected) {
      this.setLobbyError('Aguarde a conexão para apagar a sala.');
      return;
    }

    this.setLobbyError('');
    this.socket.send({
      type: 'DELETE_ROOM',
      playerId: this.playerId,
      roomId: roomId || roomCode,
      roomCode: roomCode || ''
    });
  }

  renderMyRoomsList() {
    const listEl = document.getElementById('my-rooms-list');
    const emptyEl = document.getElementById('my-rooms-empty');
    const badgeEl = document.getElementById('my-rooms-count-badge');

    const count = Array.isArray(this.myRooms) ? this.myRooms.length : 0;
    if (badgeEl) {
      badgeEl.textContent = String(count);
      badgeEl.classList.toggle('hidden', count === 0);
    }

    if (!listEl || !emptyEl) return;
    emptyEl.classList.toggle('hidden', count > 0);
    if (count === 0) {
      listEl.innerHTML = '';
      return;
    }

    listEl.innerHTML = this.myRooms
      .map((r) => {
        const isCurrent = Boolean(
          this.room && ((r.id && this.room.id === r.id) || (r.roomCode && this.room.roomCode === r.roomCode))
        );
        const consoleLabel = r.console === 'nds' ? 'DS' : 'GBA';
        const gameLabel = GAME_VERSION_LABELS[r.gameVersion] || r.gameVersion || '';
        const formatLabel = r.formatLabel || r.format || '';
        const playersCount = Number(r.playersCount) || 0;
        const maxPlayers = Number(r.maxPlayers) || 2;
        const playersText = `${playersCount}/${maxPlayers} jogadores`;

        return `
          <div class="my-room-card ${isCurrent ? 'is-current' : ''}">
            <div class="my-room-info">
              <div class="my-room-top">
                <span class="my-room-code">${escapeHtml(r.roomCode)}</span>
                <span class="my-room-tag">${escapeHtml(consoleLabel)} · ${escapeHtml(gameLabel)}</span>
                ${r.hasPassword ? '<span class="my-room-tag is-locked">Com senha</span>' : ''}
                ${r.randomizerEnabled ? '<span class="my-room-tag">Randomizer</span>' : ''}
                ${isCurrent ? '<span class="my-room-tag is-current">Atual</span>' : ''}
              </div>
              <div class="my-room-meta">${escapeHtml(formatLabel)} · ${escapeHtml(playersText)}</div>
            </div>
            <div class="my-room-actions">
              <button
                type="button"
                class="btn-xs"
                data-enter-room-code="${escapeHtml(r.roomCode)}"
                aria-label="Entrar na sala ${escapeHtml(r.roomCode)}"
                ${isCurrent ? 'disabled' : ''}
              >${isCurrent ? 'Na Sala' : 'Entrar'}</button>
              <button
                type="button"
                class="btn-danger-xs"
                data-delete-room-id="${escapeHtml(r.id)}"
                data-delete-room-code="${escapeHtml(r.roomCode)}"
                aria-label="Apagar sala ${escapeHtml(r.roomCode)}"
              >Apagar</button>
            </div>
          </div>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-enter-room-code]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!btn.disabled) {
          this.enterMyRoom(btn.dataset.enterRoomCode);
        }
      });
    });

    listEl.querySelectorAll('[data-delete-room-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        btn.disabled = true;
        this.deleteMyRoom(btn.dataset.deleteRoomId, btn.dataset.deleteRoomCode);
      });
    });
  }

  populateEditRoomForm({ force = false } = {}) {
    if (!this.room) return;
    const room = this.room;
    const me = this.getMe();
    const isHost = Boolean(me?.isHost);
    const roomConsole = room.console || (isNdsGameVersion(room.gameVersion) ? 'nds' : 'gba');
    const consoleLabel = roomConsole === 'nds' ? 'Portátil Dual-Screen' : 'Portátil 32-bit';
    const gameLabel = GAME_VERSION_LABELS[room.gameVersion] || room.gameVersion;
    const fixedCode = room.roomCode || room.displayName || '';

    const setText = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    setText('edit-room-code', fixedCode || '—');
    setText('edit-room-console', consoleLabel);
    setText('edit-room-cartridge', gameLabel);
    setText('edit-room-format', room.formatMeta?.label || room.format);

    const rand = normalizeRandomizerConfig(room.randomizer);
    const randParts = [];
    if (rand.wildEncounters) randParts.push('Selvagens');
    if (rand.trainers) randParts.push('Treinadores');
    if (rand.starters) randParts.push('Iniciais');
    const randSummary = rand.enabled
      ? `Ativo · Seed ${rand.seed || 'AUTO'}${randParts.length ? ` · ${randParts.join(', ')}` : ''}${rand.banLegendaries ? ' · Sem lendários' : ''}${rand.powerScaled ? ' · Força equilibrada' : ''}`
      : 'Desativado';
    setText('edit-room-randomizer', randSummary);

    document.getElementById('edit-readonly-note')?.classList.toggle('hidden', isHost);
    const saveBtn = document.getElementById('edit-save-btn');
    if (saveBtn && !this.pendingLobbySubmit) {
      saveBtn.disabled = !isHost;
      saveBtn.textContent = 'Salvar Alterações';
    }

    const skipInputs = !force && this._editFormDirty;
    const pwInput = document.getElementById('edit-room-password');
    const removePw = document.getElementById('edit-remove-password');
    const removePwLabel = removePw?.closest('.edit-remove-pw');

    if (!skipInputs) {
      setText('edit-password-status', room.hasPassword ? 'Protegida por senha' : 'Sala aberta');
      if (pwInput) {
        pwInput.value = '';
        pwInput.disabled = !isHost;
      }
      if (removePw) {
        removePw.checked = false;
        removePw.disabled = !isHost || !room.hasPassword;
      }
      if (removePwLabel) {
        removePwLabel.classList.toggle('is-disabled', !isHost || !room.hasPassword);
        removePwLabel.title = !room.hasPassword ? 'Esta sala não possui senha configurada.' : '';
      }
      for (const r of RULE_LABELS) {
        const el = document.getElementById(`edit-rule-cfg-${r.key}`);
        if (el) {
          el.checked = Boolean(room.rules?.[r.key]);
          el.disabled = !isHost;
        }
      }
      const setRandChk = (id, val) => {
        const el = document.getElementById(id);
        if (el) {
          el.checked = Boolean(val);
          el.disabled = !isHost;
        }
      };
      setRandChk('edit-rand-cfg-enabled', rand.enabled);
      setRandChk('edit-rand-cfg-wildEncounters', rand.wildEncounters);
      setRandChk('edit-rand-cfg-trainers', rand.trainers);
      setRandChk('edit-rand-cfg-starters', rand.starters);
      setRandChk('edit-rand-cfg-powerScaled', rand.powerScaled);
      setRandChk('edit-rand-cfg-banLegendaries', rand.banLegendaries);
      const editSeedEl = document.getElementById('edit-rand-cfg-seed');
      if (editSeedEl) {
        editSeedEl.value = rand.seed || '';
        editSeedEl.disabled = !isHost;
      }
    } else {
      if (removePw) {
        removePw.disabled = !isHost || !room.hasPassword;
        if (!room.hasPassword) removePw.checked = false;
      }
      if (removePwLabel) {
        removePwLabel.classList.toggle('is-disabled', !isHost || !room.hasPassword);
      }
    }
  }

  updateRoutePanelVisibility(show, expandSidebar = false) {
    const ids = ['routes-panel-header', 'routes-panel-controls', 'routes-list'];
    for (const id of ids) {
      document.getElementById(id)?.classList.toggle('hidden', !show);
    }
    document.getElementById('toggle-left-btn')?.classList.toggle('hidden', !show);

    const workspace = document.getElementById('workspace');
    if (!workspace) return;
    if (!show) {
      workspace.classList.add('left-collapsed');
      document.body.classList.remove('mobile-left-open');
      this.syncMobileBackdrop();
    } else if (expandSidebar && !this.isMobileViewport()) {
      workspace.classList.remove('left-collapsed');
    }
  }

  getMe() {
    if (!this.room) return null;
    return this.room.players.find((p) => p.id === this.playerId) || null;
  }

  getActiveGameVersion() {
    if (this.isNdsMode()) {
      return this.ndsBridge?.romHeader?.gameVersion || this.room?.gameVersion || 'bw';
    }
    const raw =
      this.romCatalog?.header?.gameVersion ||
      this.bridge.detectedLayout?.version ||
      this.room?.gameVersion ||
      'emerald';
    return raw === 'firered_slnet' ? 'firered' : raw;
  }

  getActiveRoutesList(gameVersion = this.getActiveGameVersion()) {
    if (!isNdsGameVersion(gameVersion)) {
      return getRoutesForGame(gameVersion);
    }
    const baseRoutes = getGen5Routes(gameVersion);
    const rand = this.room?.randomizer;
    if (!rand?.enabled || !rand.wildEncounters) {
      return baseRoutes;
    }
    const cacheKey = `${gameVersion}:${rand.seed || ''}:${rand.powerScaled ? 1 : 0}:${rand.banLegendaries ? 1 : 0}`;
    if (this._gen5RandRoutesCache.key === cacheKey && this._gen5RandRoutesCache.routes) {
      return this._gen5RandRoutesCache.routes;
    }
    const randomized = buildRandomizedGen5Routes(baseRoutes, rand);
    this._gen5RandRoutesCache = { key: cacheKey, routes: randomized };
    return randomized;
  }

  getActiveSpeciesName(speciesId) {
    if (this.isNdsMode()) return getGen5SpeciesName(speciesId);
    if (this.romCatalog) return this.romCatalog.getSpeciesName(speciesId);
    return getSpeciesName(speciesId);
  }

  isWildRandomizerActive() {
    const r = this.room?.randomizer;
    return Boolean(r?.enabled && r.wildEncounters !== false);
  }

  isStarterRandomizerActive() {
    const r = this.room?.randomizer;
    return Boolean(r?.enabled && r.starters !== false);
  }

  isRouteEncounterCompleted(record, me = null) {
    if (!record) return false;
    if (me && record.members && record.members[me.id]) return true;
    const status = record.linkStatus || 'AVAILABLE';
    return status === 'LINKED' || status === 'FAILED' || status === 'DEAD_PENDING_RELEASE' || status === 'RELEASED';
  }

  shouldHideRouteSpoilers(route, record = null, me = null) {
    const isStarterOnly = route?.category === 'Inicial';
    const randActive = isStarterOnly ? this.isStarterRandomizerActive() : this.isWildRandomizerActive();
    if (!randActive) return false;
    return !this.isRouteEncounterCompleted(record, me);
  }

  shouldHideStarterSpoilers(route, record = null, me = null) {
    if (!this.isStarterRandomizerActive()) return false;
    return !this.isRouteEncounterCompleted(record, me);
  }

  getSpriteFallbackUrl(speciesId, label = '') {
    if (!speciesId) return '';
    if (this.isNdsMode()) {
      return buildGen5SpriteSvg(speciesId, label || getGen5SpeciesName(speciesId));
    }
    const fallbackLabel = label || (this.romCatalog ? this.romCatalog.getSpeciesName(speciesId) : getSpeciesName(speciesId));
    return buildFallbackSpriteSvg(speciesId, fallbackLabel);
  }

  getSpriteUrl(speciesId, label = '') {
    const id = Number(speciesId);
    if (!Number.isInteger(id) || id <= 0) return '';
    if (this.isNdsMode()) {
      return buildGen5SpriteSvg(id, label || getGen5SpeciesName(id));
    }
    if (this.romCatalog) {
      const romSprite = this.romCatalog.getSpriteDataUrl(id);
      if (romSprite && !romSprite.startsWith('data:image/svg+xml')) {
        return romSprite;
      }
    }
    const fallbackLabel = label || (this.romCatalog ? this.romCatalog.getSpeciesName(id) : getSpeciesName(id));
    return buildFallbackSpriteSvg(id, fallbackLabel);
  }

  renderSpriteImg(speciesId, label = '', className = '', alt = '') {
    const url = this.getSpriteUrl(speciesId, label);
    if (!url) return '';
    const fallback = this.getSpriteFallbackUrl(speciesId, label);
    const fbAttr = fallback && fallback !== url ? ` data-fallback="${fallback}"` : '';
    return `<img src="${url}"${fbAttr} class="${className}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async" />`;
  }

  getRouteNameMap(gameVersion) {
    const key = gameVersion || 'emerald';
    if (!this._routeNameMapCache.has(key)) {
      const map = new Map();
      for (const r of this.getActiveRoutesList(key)) {
        map.set(r.id, r.name);
      }
      this._routeNameMapCache.set(key, map);
    }
    return this._routeNameMapCache.get(key);
  }

  getRouteNameById(routeId) {
    if (routeId === null || routeId === undefined) return 'Mapa desconhecido';
    const idNum = Number(routeId);
    const map = this.getRouteNameMap(this.getActiveGameVersion());
    if (map.has(idNum)) return map.get(idNum);
    return `Área #${routeId}`;
  }

  getPoseLocationName(pose) {
    if (!pose) return 'Mapa desconhecido';
    if (pose.routeId !== null && pose.routeId !== undefined) {
      return this.getRouteNameById(pose.routeId);
    }
    if (
      this.getActiveGameVersion() === 'firered' &&
      pose.mapGroup !== undefined &&
      pose.mapNum !== undefined
    ) {
      const frLoc = getFireRedLocationItems(pose.mapGroup, pose.mapNum);
      if (frLoc?.mapName) return frLoc.mapName;
    }
    return 'Mapa desconhecido';
  }

  bindUiEvents() {
    document.getElementById('toggle-left-btn').addEventListener('click', () => {
      if (this.isNdsMode() ? !this.ndsRomLoaded : !this.romLoaded) return;
      if (this.isMobileViewport()) {
        this.openMobileDrawer('left');
      } else {
        document.getElementById('workspace').classList.toggle('left-collapsed');
      }
    });
    document.getElementById('toggle-right-btn').addEventListener('click', () => {
      if (this.isMobileViewport()) {
        this.openMobileDrawer('right');
      } else {
        document.getElementById('workspace').classList.toggle('right-collapsed');
      }
    });

    document.getElementById('mobile-menu-fab')?.addEventListener('click', () => {
      this.toggleMobileChrome();
    });
    document.getElementById('mobile-hide-chrome-btn')?.addEventListener('click', () => {
      this.closeAllMobileOverlays();
    });
    document.getElementById('close-left-drawer-btn')?.addEventListener('click', () => {
      this.closeAllMobileOverlays();
    });
    document.getElementById('close-right-drawer-btn')?.addEventListener('click', () => {
      this.closeAllMobileOverlays();
    });
    document.getElementById('mobile-drawer-backdrop')?.addEventListener('click', () => {
      this.closeAllMobileOverlays();
    });
    document.getElementById('toggle-touch-pad-btn')?.addEventListener('click', () => {
      this.applyTouchPadVisibility(!this.touchPadHidden);
    });
    window.addEventListener('resize', () => {
      if (!this.isMobileViewport()) {
        this.closeAllMobileOverlays();
      }
    });

    document.querySelectorAll('#lobby-console-switch .console-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setLobbyConsole(btn.dataset.console);
      });
    });

    document.getElementById('input-format').addEventListener('change', () => {
      this.updateLobbyFormatVisibility();
    });

    document.querySelectorAll('#lobby-mode-tabs .lobby-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!btn.disabled) {
          this.setLobbyMode(btn.dataset.lobbyMode);
        }
      });
    });

    const syncPlayerNameInputs = (sourceId, targetId) => {
      const src = document.getElementById(sourceId);
      const dst = document.getElementById(targetId);
      if (src && dst) {
        src.addEventListener('input', () => {
          dst.value = src.value;
        });
      }
    };
    syncPlayerNameInputs('create-player-name', 'input-player-name');
    syncPlayerNameInputs('input-player-name', 'create-player-name');

    document.getElementById('edit-remove-password')?.addEventListener('change', (e) => {
      this._editFormDirty = true;
      const pwInput = document.getElementById('edit-room-password');
      const statusEl = document.getElementById('edit-password-status');
      const checked = Boolean(e.target.checked);
      if (pwInput) {
        pwInput.disabled = checked || !this.getMe()?.isHost;
        if (checked) pwInput.value = '';
      }
      if (statusEl && this.room) {
        statusEl.textContent = checked
          ? 'Será removida ao salvar'
          : (this.room.hasPassword ? 'Protegida por senha' : 'Sala aberta');
      }
    });

    const editFormEl = document.getElementById('edit-room-form');
    if (editFormEl) {
      const markEditDirty = () => { this._editFormDirty = true; };
      editFormEl.addEventListener('input', markEditDirty);
      editFormEl.addEventListener('change', markEditDirty);
    }

    const closeLobbyBtn = document.getElementById('close-lobby-btn');
    if (closeLobbyBtn) closeLobbyBtn.classList.add('hidden');

    document.getElementById('open-lobby-btn').addEventListener('click', () => {
      this.closeAllMobileOverlays();
      this.touchGamepad?.releaseAll();
      this.setLobbyError('');
      this.requestMyRooms();
      if (this.room) {
        if (closeLobbyBtn) closeLobbyBtn.classList.remove('hidden');
        this.setLobbyMode('edit');
      } else {
        if (closeLobbyBtn) closeLobbyBtn.classList.add('hidden');
        this.setLobbyMode('create');
      }
      document.getElementById('lobby-modal').classList.remove('hidden');
    });

    document.getElementById('close-lobby-btn').addEventListener('click', () => {
      if (this.room) document.getElementById('lobby-modal').classList.add('hidden');
    });

    document.getElementById('lang-toggle-btn')?.addEventListener('click', () => {
      this.applyLanguage(this.lang === 'en' ? 'pt' : 'en', { rerender: true });
    });

    document.getElementById('change-rom-btn')?.addEventListener('click', () => {
      document.getElementById('tools-dropdown-menu')?.classList.add('hidden');
      if (this.isNdsMode()) {
        document.getElementById('nds-rom-file-input')?.click();
      } else {
        document.getElementById('rom-file-input')?.click();
      }
    });

    const expandBtn = document.getElementById('toggle-expand-routes-btn');
    if (expandBtn) {
      expandBtn.addEventListener('click', () => {
        this.expandAllRoutes = !this.expandAllRoutes;
        expandBtn.textContent = this.expandAllRoutes ? 'Focar na Rota Atual' : 'Ver Todas as Rotas';
        this.renderRouteMonitor();
      });
    }

    const coopToggleBtn = document.getElementById('toggle-coop-overlay-btn');
    if (coopToggleBtn) {
      coopToggleBtn.addEventListener('click', () => {
        this.coopOverlay.setEnabled(!this.coopOverlay.enabled);
        coopToggleBtn.classList.toggle('active', this.coopOverlay.enabled);
        coopToggleBtn.textContent = this.coopOverlay.enabled ? 'Parceiro: Visível' : 'Parceiro: Oculto';
        this.bridge.canvas?.focus();
      });
    }

    const volumeMuteBtn = document.getElementById('volume-mute-btn');
    const volumeSlider = document.getElementById('volume-slider');
    if (volumeMuteBtn) {
      volumeMuteBtn.addEventListener('click', () => {
        this.bridge.toggleMute();
        this.ndsBridge.muted = this.bridge.muted;
        this.ndsBridge.volume = this.bridge.volume;
        this.ndsBridge._applyGainVolume();
        this.link4Host?.setMuted(this.bridge.muted);
        this.link4Host?.setVolume(this.bridge.volume);
        this.link4Guest?.setMuted(this.bridge.muted);
        this.link4Guest?.setVolume(this.bridge.volume);
        this.getActiveBridge()?.canvas?.focus();
      });
    }
    if (volumeSlider) {
      volumeSlider.addEventListener('input', (e) => {
        const pct = Number(e.target.value);
        if (Number.isFinite(pct)) {
          this.bridge.setVolume(pct / 100);
          this.ndsBridge.setVolume(pct / 100, { silent: true });
          this.link4Host?.setVolume(pct / 100);
          this.link4Guest?.setVolume(pct / 100);
        }
      });
      volumeSlider.addEventListener('change', () => {
        this.getActiveBridge()?.canvas?.focus();
      });
    }

    const ndsLayoutBtn = document.getElementById('nds-layout-btn');
    if (ndsLayoutBtn) {
      ndsLayoutBtn.addEventListener('click', () => {
        const next = this.ndsLayout === 'side-by-side' ? 'vertical' : 'side-by-side';
        this.applyNdsLayout(next);
        this.ndsBridge.canvas?.focus();
      });
    }

    const ndsPauseBtn = document.getElementById('nds-pause-btn');
    if (ndsPauseBtn) {
      ndsPauseBtn.addEventListener('click', () => {
        if (!this.ndsBridge.isReady()) {
          return this.showToast('Carregue primeiro uma ROM .nds para pausar ou retomar.', 'warning');
        }
        this.ndsBridge.togglePause();
        this.ndsBridge.canvas?.focus();
      });
    }

    const ffToggleBtn = document.getElementById('ff-toggle-btn');
    const ffSpeedSelect = document.getElementById('ff-speed-select');

    ffToggleBtn.addEventListener('click', () => {
      const activeBridge = this.getActiveBridge();
      if (!activeBridge) return;
      if (activeBridge.fastForwardSpeed > 1) {
        activeBridge.setFastForward(1);
      } else {
        const chosen = Number(ffSpeedSelect.value) || 3;
        activeBridge.setFastForward(chosen);
      }
      activeBridge.canvas?.focus();
    });

    ffSpeedSelect.addEventListener('change', () => {
      const activeBridge = this.getActiveBridge();
      if (!activeBridge) return;
      const chosen = Number(ffSpeedSelect.value) || 3;
      activeBridge.preferredFastForwardSpeed = chosen;
      if (activeBridge.fastForwardSpeed > 1) {
        activeBridge.setFastForward(chosen);
      }
      activeBridge.canvas?.focus();
    });

    const controlsModal = document.getElementById('controls-modal');
    const ffBehaviorSelect = document.getElementById('ff-behavior-select');
    ffBehaviorSelect.value = this.bridge.fastForwardMode;

    document.getElementById('open-controls-btn').addEventListener('click', () => {
      this.closeAllMobileOverlays();
      this.touchGamepad?.releaseAll();
      this.listeningButtonId = null;
      this.bridge.isRemapping = false;
      this.ndsBridge.isRemapping = false;
      const isNds = this.isNdsMode();
      const titleEl = document.getElementById('controls-modal-title');
      if (titleEl) {
        titleEl.textContent = isNds ? 'Configurar Controles (Tela Dupla)' : 'Configurar Controles (32-bit)';
      }
      document.getElementById('ff-mode-row')?.classList.toggle('hidden', isNds);
      ffBehaviorSelect.value = this.bridge.fastForwardMode;
      this.renderKeymapModal();
      controlsModal.classList.remove('hidden');
    });

    const patchFileInput = document.getElementById('patch-file-input');
    const triggerPatchPicker = () => {
      document.getElementById('tools-dropdown-menu')?.classList.add('hidden');
      patchFileInput?.click();
    };
    document.getElementById('apply-patch-btn')?.addEventListener('click', triggerPatchPicker);
    document.getElementById('overlay-patch-btn')?.addEventListener('click', triggerPatchPicker);
    patchFileInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) await this.applyUserPatchFile(file);
    });

    const toolsBtn = document.getElementById('tools-menu-btn');
    const toolsMenu = document.getElementById('tools-dropdown-menu');
    if (toolsBtn && toolsMenu) {
      toolsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toolsMenu.classList.toggle('hidden');
      });

      document.addEventListener('click', (e) => {
        if (!toolsMenu.contains(e.target) && e.target !== toolsBtn) {
          toolsMenu.classList.add('hidden');
        }
      });
    }

    const closeControlsModal = () => {
      this.listeningButtonId = null;
      this.bridge.isRemapping = false;
      this.ndsBridge.isRemapping = false;
      controlsModal.classList.add('hidden');
      this.getActiveBridge()?.canvas?.focus();
    };

    document.getElementById('close-controls-btn').addEventListener('click', closeControlsModal);
    document.getElementById('done-controls-btn').addEventListener('click', closeControlsModal);

    ffBehaviorSelect.addEventListener('change', () => {
      this.bridge.setFastForwardMode(ffBehaviorSelect.value);
      this.showToast(
        ffBehaviorSelect.value === 'hold'
          ? 'Modo Segurar ativado: mantenha a tecla pressionada para acelerar.'
          : 'Modo Alternar ativado: pressione uma vez para ligar ou desligar o Fast Forward.',
        'info'
      );
    });

    document.getElementById('reset-controls-btn').addEventListener('click', () => {
      this.listeningButtonId = null;
      this.bridge.isRemapping = false;
      this.ndsBridge.isRemapping = false;
      this.getActiveBridge().resetKeymap();
      this.renderKeymapModal();
      this.showToast('Controles restaurados para o padrão.', 'info');
    });

    window.addEventListener(
      'keydown',
      (e) => {
        if (e.code === 'Escape' && !document.getElementById('confirm-modal')?.classList.contains('hidden')) {
          e.preventDefault();
          this.closeConfirmModal();
          return;
        }
        if (!this.listeningButtonId) return;
        e.preventDefault();
        e.stopImmediatePropagation();

        if (e.code === 'Escape') {
          this.listeningButtonId = null;
          this.bridge.isRemapping = false;
          this.ndsBridge.isRemapping = false;
          this.renderKeymapModal();
          return;
        }

        const targetBtn = this.listeningButtonId;
        this.getActiveBridge().setButtonMapping(targetBtn, e.code, e.key);
        this.listeningButtonId = null;
        this.bridge.isRemapping = false;
        this.ndsBridge.isRemapping = false;
        this.renderKeymapModal();
      },
      true
    );

    document.getElementById('copy-code-btn').addEventListener('click', async () => {
      const valueToCopy = (this.room?.roomCode || this.room?.displayName || '').trim();
      if (!valueToCopy) {
        return this.showToast('Crie uma sala primeiro para gerar o código fixo.', 'warning');
      }
      try {
        await navigator.clipboard.writeText(valueToCopy);
        this.showToast(`Código copiado: ${valueToCopy}`, 'info');
      } catch {
        this.showToast(`Código da sala: ${valueToCopy}`, 'info');
      }
    });

    // 1. CRIAR SALA (define console GBA/DS, cartucho, modo, regras e randomizer)
    document.getElementById('create-room-form').addEventListener('submit', (e) => {
      e.preventDefault();
      this.setLobbyError('');

      const rules = {};
      for (const r of RULE_LABELS) {
        const el = document.getElementById(`rule-cfg-${r.key}`);
        rules[r.key] = el ? el.checked : r.defaultValue !== false;
      }

      const randomizer = normalizeRandomizerConfig({
        enabled: document.getElementById('rand-cfg-enabled')?.checked,
        seed: document.getElementById('rand-cfg-seed')?.value || '',
        wildEncounters: document.getElementById('rand-cfg-wildEncounters')?.checked !== false,
        trainers: document.getElementById('rand-cfg-trainers')?.checked !== false,
        starters: document.getElementById('rand-cfg-starters')?.checked !== false,
        powerScaled: document.getElementById('rand-cfg-powerScaled')?.checked !== false,
        banLegendaries: document.getElementById('rand-cfg-banLegendaries')?.checked !== false
      });

      const playerName = (document.getElementById('create-player-name')?.value || 'Treinador').trim() || 'Treinador';
      const password = document.getElementById('create-room-password')?.value || '';
      const consoleType = document.getElementById('input-console')?.value === 'nds' ? 'nds' : 'gba';
      const format = document.getElementById('input-format').value;
      const gameVersion = document.getElementById('input-game-version').value;
      const isCoop = isCoopFormatId(format);
      const team = document.getElementById('input-team').value;

      localStorage.setItem('sl_player_name', playerName);
      localStorage.setItem('sl_last_console', consoleType);
      localStorage.setItem('sl_last_format', format);
      localStorage.setItem('sl_game_version', gameVersion);
      if (!isCoop) {
        localStorage.setItem('sl_last_team', team);
      }

      const createPayload = {
        type: 'JOIN_ROOM',
        mode: 'create',
        playerId: this.playerId,
        playerName,
        roomId: '',
        password,
        console: consoleType,
        format,
        gameVersion,
        rules,
        randomizer
      };
      if (!isCoop) {
        createPayload.team = team;
      }

      this.lastRoomJoinPassword = password;
      this.pendingLobbySubmit = true;
      this._pendingAuditJoinMode = 'create';
      const createPwEl = document.getElementById('create-room-password');
      if (createPwEl) createPwEl.value = '';
      if (!this.socket.send(createPayload)) {
        this.pendingLobbySubmit = false;
        this._pendingAuditJoinMode = '';
        if (!this.socket.isConfigured()) {
          this.setLobbyError('Configure o endereço do servidor Co-op acima para criar salas.');
          document.getElementById('desktop-server-bar')?.classList.remove('hidden');
          document.getElementById('desktop-server-url-input')?.focus();
        } else {
          this.setLobbyError('Sem conexão com o servidor. Confira o endereço e tente novamente.');
        }
      }
    });

    // 2. ENTRAR EM SALA (somente nome, código fixo e senha)
    document.getElementById('join-room-form').addEventListener('submit', (e) => {
      e.preventDefault();
      this.setLobbyError('');

      const playerName = (document.getElementById('input-player-name')?.value || 'Treinador').trim() || 'Treinador';
      const rawRoomId = document.getElementById('input-room-id').value.trim().toUpperCase();
      const password = document.getElementById('input-room-password').value;

      if (!rawRoomId) {
        this.setLobbyError('Informe o código fixo da sala para entrar.');
        return;
      }

      localStorage.setItem('sl_player_name', playerName);
      if (!/^[0-9a-f]{16}$/i.test(rawRoomId)) {
        localStorage.setItem('sl_last_room', rawRoomId);
      }

      this.lastRoomJoinPassword = password;
      this.pendingLobbySubmit = true;
      this._pendingAuditJoinMode = 'join';
      if (!this.socket.send({
        type: 'JOIN_ROOM',
        mode: 'join',
        playerId: this.playerId,
        playerName,
        roomId: rawRoomId,
        password
      })) {
        this.pendingLobbySubmit = false;
        this._pendingAuditJoinMode = '';
        if (!this.socket.isConfigured()) {
          this.setLobbyError('Configure o endereço do servidor Co-op acima para entrar em salas.');
          document.getElementById('desktop-server-bar')?.classList.remove('hidden');
          document.getElementById('desktop-server-url-input')?.focus();
        } else {
          this.setLobbyError('Sem conexão com o servidor. Confira o endereço e tente novamente.');
        }
      }
    });

    // 3. EDITAR SALA (console/código/cartucho fixos; host edita senha, regras e randomizer)
    document.getElementById('edit-room-form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!this.room) {
        this.setLobbyError('Nenhuma sala ativa para editar.');
        return;
      }
      if (!this.getMe()?.isHost) {
        this.setLobbyError('Apenas o host pode alterar as configurações da sala.');
        return;
      }
      if (!this.socket?.connected) {
        this.setLobbyError('Sem conexão com o servidor. Aguarde reconectar e tente novamente.');
        return;
      }
      this.setLobbyError('');

      const rules = {};
      for (const r of RULE_LABELS) {
        const el = document.getElementById(`edit-rule-cfg-${r.key}`);
        rules[r.key] = el ? el.checked : Boolean(this.room.rules?.[r.key]);
      }

      const randomizer = normalizeRandomizerConfig({
        enabled: document.getElementById('edit-rand-cfg-enabled')?.checked,
        seed: document.getElementById('edit-rand-cfg-seed')?.value || '',
        wildEncounters: document.getElementById('edit-rand-cfg-wildEncounters')?.checked !== false,
        trainers: document.getElementById('edit-rand-cfg-trainers')?.checked !== false,
        starters: document.getElementById('edit-rand-cfg-starters')?.checked !== false,
        powerScaled: document.getElementById('edit-rand-cfg-powerScaled')?.checked !== false,
        banLegendaries: document.getElementById('edit-rand-cfg-banLegendaries')?.checked !== false
      });

      const removePassword = Boolean(document.getElementById('edit-remove-password')?.checked);
      const newPassword = removePassword ? '' : (document.getElementById('edit-room-password')?.value || '').trim();

      const saveBtn = document.getElementById('edit-save-btn');
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Salvando...';
      }
      if (this._editSaveTimer) clearTimeout(this._editSaveTimer);
      this._editSaveTimer = setTimeout(() => {
        if (this.pendingLobbySubmit) {
          this.pendingLobbySubmit = false;
          if (saveBtn) {
            saveBtn.disabled = !this.getMe()?.isHost;
            saveBtn.textContent = 'Salvar Alterações';
          }
          this.setLobbyError('Não foi possível confirmar as alterações. Tente novamente.');
        }
      }, 4500);

      this.pendingLobbySubmit = true;
      this.socket.send({
        type: 'UPDATE_ROOM',
        rules,
        randomizer,
        newPassword,
        removePassword
      });
    });

    const romInput = document.getElementById('rom-file-input');
    document.getElementById('select-rom-btn').addEventListener('click', () => romInput.click());
    romInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        await this.loadGbaRomFromFile(file, { saveToCache: true, isAutoRestore: false });
      } finally {
        e.target.value = '';
      }
    });

    const ndsRomInput = document.getElementById('nds-rom-file-input');
    const selectNdsRomBtn = document.getElementById('select-nds-rom-btn');
    if (selectNdsRomBtn && ndsRomInput) {
      selectNdsRomBtn.addEventListener('click', () => ndsRomInput.click());
      ndsRomInput.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          await this.loadNdsRomFromFile(file, { saveToCache: true, isAutoRestore: false });
        } finally {
          e.target.value = '';
        }
      });
    }

    const savInput = document.getElementById('sav-file-input');
    const ndsSavInput = document.getElementById('nds-sav-file-input');
    document.getElementById('import-sav-btn').addEventListener('click', () => {
      document.getElementById('tools-dropdown-menu')?.classList.add('hidden');
      if (this.isNdsMode()) {
        if (!this.ndsBridge.isReady()) {
          return this.showToast('Abra um jogo .nds primeiro.', 'warning');
        }
        ndsSavInput?.click();
        return;
      }
      if (this.bridge.mode !== 'WASM') {
        return this.showToast('Abra um jogo .gba primeiro.', 'warning');
      }
      savInput.click();
    });
    savInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const ok = await this.bridge.importSaveFile(file);
      if (ok) this.monitor.resetTracking();
      this.showToast(
        ok ? 'Save carregado.' : 'Não foi possível carregar este save.',
        ok ? 'info' : 'danger'
      );
      e.target.value = '';
    });

    if (ndsSavInput) {
      ndsSavInput.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const ok = await this.ndsBridge.importSaveFile(file);
        this.showToast(
          ok ? 'Save carregado.' : 'Não foi possível carregar este save.',
          ok ? 'info' : 'danger'
        );
        e.target.value = '';
      });
    }

    document.getElementById('export-sav-btn').addEventListener('click', () => {
      document.getElementById('tools-dropdown-menu')?.classList.add('hidden');
      let ok = false;
      if (this.link4Host?.active) {
        const bytes = this.link4Host.exportSlotSave(0);
        if (bytes && bytes.length > 0) {
          this._downloadBytesAsSave(bytes, this.link4Host.romTitle || this.bridge.romName || 'quetzal_host');
          ok = true;
        }
      } else if (this.link4Guest?.active || this.link4Guest?.lastSaveBase64) {
        ok = this.link4Guest.exportSaveFile(this.link4Guest.romTitle || 'quetzal_guest');
      } else {
        ok = this.getActiveBridge().exportSaveFile();
      }
      if (!ok) {
        this.showToast('Nenhum save disponível ainda.', 'warning');
      } else {
        this._syncCurrentSaveToDesktopFolder({ silent: true });
        this.showToast('Save exportado.', 'info');
      }
    });

    const confirmModal = document.getElementById('confirm-modal');
    const closeConfirmBtn = document.getElementById('close-confirm-btn');
    const cancelConfirmBtn = document.getElementById('confirm-cancel-btn');
    const acceptConfirmBtn = document.getElementById('confirm-accept-btn');

    closeConfirmBtn?.addEventListener('click', () => this.closeConfirmModal());
    cancelConfirmBtn?.addEventListener('click', () => this.closeConfirmModal());
    confirmModal?.addEventListener('click', (e) => {
      if (e.target === confirmModal) this.closeConfirmModal();
    });
    acceptConfirmBtn?.addEventListener('click', async () => {
      const cb = this._confirmCallback;
      this.closeConfirmModal();
      if (typeof cb === 'function') {
        await cb();
      }
    });

    document.getElementById('erase-save-btn')?.addEventListener('click', () => {
      document.getElementById('tools-dropdown-menu')?.classList.add('hidden');
      const sysLabel = this.isNdsMode() ? 'Dual-Screen' : '32-bit';
      this.openConfirmModal({
        title: `Apagar save da ROM (${sysLabel})?`,
        message:
          'Isso vai apagar permanentemente os dados de save desta ROM salvos no navegador e reiniciar o jogo do zero. Essa ação não pode ser desfeita.',
        confirmLabel: 'Apagar Save',
        onConfirm: async () => {
          await this.eraseCurrentRomSave({ reason: 'manual' });
        }
      });
    });

    const routeSearchInput = document.getElementById('route-search');
    routeSearchInput?.addEventListener('input', (e) => {
      this.routeSearch = e.target.value.toLowerCase();
      this.renderRouteMonitor();
    });

    document.querySelectorAll('[data-route-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-route-filter]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.routeFilter = btn.dataset.routeFilter || 'CURRENT';
        if (routeSearchInput) {
          const showSearch = this.routeFilter === 'ALL';
          routeSearchInput.classList.toggle('hidden', !showSearch);
          if (!showSearch) {
            routeSearchInput.value = '';
            this.routeSearch = '';
          }
        }
        this.renderRouteMonitor();
      });
    });

    document.querySelectorAll('[data-right-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-right-tab]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.activeRightTab = btn.dataset.rightTab;
        this.renderRightPanel();
      });
    });
  }

  updateFastForwardUi(speed) {
    const btn = document.getElementById('ff-toggle-btn');
    const hud = document.getElementById('ff-hud-badge');
    const select = document.getElementById('ff-speed-select');

    if (speed > 1 && select) {
      select.value = String(speed);
    }

    if (btn) {
      btn.textContent = speed > 1 ? `FF: ${speed}x` : 'FF: 1x';
      btn.classList.toggle('active', speed > 1);
    }

    if (hud) {
      if (speed > 1) {
        hud.textContent = `FF ${speed}x`;
        hud.classList.remove('hidden');
      } else {
        hud.classList.add('hidden');
      }
    }
  }

  updateVolumeUi(volume, muted) {
    const effective = muted ? 0 : Math.max(0, Math.min(1, Number(volume) || 0));
    const pct = Math.round(effective * 100);

    const slider = document.getElementById('volume-slider');
    const label = document.getElementById('volume-value');
    const muteBtn = document.getElementById('volume-mute-btn');
    const iconOn = document.getElementById('volume-icon-on');
    const iconOff = document.getElementById('volume-icon-off');

    if (slider) {
      slider.value = String(pct);
      slider.style.background = `linear-gradient(90deg, var(--emerald) ${pct}%, rgba(139, 132, 232, 0.28) ${pct}%)`;
    }
    if (label) label.textContent = `${pct}%`;
    if (muteBtn) muteBtn.classList.toggle('muted', pct === 0);
    if (iconOn) iconOn.classList.toggle('hidden', pct === 0);
    if (iconOff) iconOff.classList.toggle('hidden', pct > 0);
  }

  renderKeymapModal() {
    const grid = document.getElementById('keymap-grid');
    if (!grid) return;

    const activeBridge = this.getActiveBridge();
    const buttonList = this.getActiveButtonList();

    const codeCounts = {};
    for (const item of buttonList) {
      const c = activeBridge.keymap[item.id]?.code;
      if (c) codeCounts[c] = (codeCounts[c] || 0) + 1;
    }

    grid.innerHTML = buttonList.map((item) => {
      const mapping = activeBridge.keymap[item.id];
      const isListening = this.listeningButtonId === item.id;
      const isConflict = !isListening && mapping?.code && codeCounts[mapping.code] > 1;
      const btnText = isListening ? 'Pressione...' : (mapping?.label || '-');

      return `
        <div class="keymap-item">
          <span class="keymap-btn-name">${escapeHtml(item.name)}</span>
          <button
            type="button"
            class="keymap-bind-btn ${isListening ? 'listening' : ''} ${isConflict ? 'conflict' : ''}"
            data-remap-btn="${item.id}"
            title="${isConflict ? 'Atenção: tecla duplicada em outro botão.' : 'Clique para alterar a tecla'}"
          >
            ${escapeHtml(btnText)}
          </button>
        </div>
      `;
    }).join('');

    grid.querySelectorAll('[data-remap-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.listeningButtonId = btn.dataset.remapBtn;
        activeBridge.isRemapping = true;
        this.renderKeymapModal();
      });
    });
  }

  onNdsRomReady(info) {
    this.ndsRomLoaded = true;
    document.getElementById('nds-rom-overlay')?.classList.add('hidden');
    this.updateRoutePanelVisibility(true, true);

    const powerLed = document.getElementById('nds-power-led');
    if (powerLed) powerLed.classList.add('active');

    const romTitle = info.romHeader?.gameName || info.romName.replace(/\.nds$/i, '');
    const statusPill = document.getElementById('rom-status-pill');
    const sourceCaption = document.getElementById('rom-source-caption');
    if (statusPill) statusPill.textContent = romTitle;
    if (sourceCaption) {
      if (info.randomizerResult?.applied) {
        sourceCaption.textContent = `Randomizer · ${info.randomizerResult.seed}`;
        sourceCaption.classList.remove('hidden');
      } else if (this.room?.randomizer?.enabled) {
        sourceCaption.textContent = `Seed · ${this.room.randomizer.seed}`;
        sourceCaption.classList.remove('hidden');
      } else {
        sourceCaption.textContent = '';
        sourceCaption.classList.add('hidden');
      }
    }

    const detectedVer = info.romHeader?.gameVersion || this.room?.gameVersion || 'bw';
    this.gen5Monitor.setGameVersion(detectedVer);
    this.gen5Monitor.resetTracking();

    if (info.randomizerResult?.applied) {
      const ndsParts = [];
      if (info.randomizerResult.routesPatched > 0) ndsParts.push(`${info.randomizerResult.routesPatched} rotas`);
      if (info.randomizerResult.trainersPatched > 0) ndsParts.push(`${info.randomizerResult.trainersPatched} treinadores`);
      this.showToast(
        `Randomizer ativo — ${ndsParts.join(' e ')} alterados.`,
        'info'
      );
    } else {
      this.showToast(`${romTitle} pronto para jogar.`, 'info');
    }
    this.applyShader(this.activeShaderId, { persist: false });
    this.ndsBridge.canvas?.focus();

    this.socket.send({
      type: 'ROM_LOADED',
      romHash: info.romHash,
      romTitle
    });

    this.syncStoryCoopMode();
    this.renderRouteMonitor();
    this.renderRightPanel();
  }

  onRomReady(info) {
    this.romLoaded = true;
    document.getElementById('rom-overlay').classList.add('hidden');
    this.updateRoutePanelVisibility(true, true);

    const powerLed = document.getElementById('power-led');
    if (powerLed) powerLed.classList.toggle('active', info.mode === 'WASM');

    const statusPill = document.getElementById('rom-status-pill');
    const sourceCaption = document.getElementById('rom-source-caption');
    let romTitle = info.romName.replace(/\.gba$/i, '');

    if (this.romCatalog) {
      this.romCatalog.dispose();
      this.romCatalog = null;
    }

    if (info.romBytes && info.romBytes.length >= 192) {
      try {
        this.romCatalog = new Gen3RomCatalog(info.romBytes, info.romName || '');
        if (info.randomizerResult?.starterIds?.length === 3) {
          this.romCatalog.setStarterOverrides(info.randomizerResult.starterIds);
        }
        this.monitor.setRomCatalog(this.romCatalog);
        this.bridge.isQuetzal = Boolean(this.romCatalog.header?.isQuetzal);
        this.bridge.cachedEwramBase = null;
        this.bridge.cachedIwramBase = null;
        const summary = this.romCatalog.getSummary();
        romTitle = summary.gameName || romTitle;
        this._applyRomCatalogToWorldData(this.romCatalog, romTitle);
        this.bridge.preferredGameVersion = summary.gameVersion;
        this.monitor.setGameVersion(summary.gameVersion);
        this.monitor.appliedInitialSetDefault = false;
        this.coopOverlay.setGameVersion(summary.gameVersion);

        if (statusPill) statusPill.textContent = romTitle;
        if (sourceCaption) {
          sourceCaption.textContent = '';
          sourceCaption.classList.add('hidden');
        }
      } catch {
        this.romCatalog = null;
        this.monitor.setRomCatalog(null);
        this._applyRomCatalogToWorldData(null, romTitle);
        if (statusPill) statusPill.textContent = romTitle;
        if (sourceCaption) {
          sourceCaption.textContent = '';
          sourceCaption.classList.add('hidden');
        }
      }
    } else {
      this.romCatalog = null;
      this.monitor.setRomCatalog(null);
      this._applyRomCatalogToWorldData(null, romTitle);
      if (statusPill) statusPill.textContent = romTitle;
      if (sourceCaption) {
        sourceCaption.textContent = '';
        sourceCaption.classList.add('hidden');
      }
    }

    const isSlNetRom = Boolean(
      info.fireRedCoopPatched ||
      this.bridge.isFireRedSlNet ||
      this.romCatalog?.header?.isFireRedSlNet
    );
    if (isSlNetRom) {
      this.monitor.setGameVersion('firered_slnet');
      this.bridge.preferredGameVersion = 'firered_slnet';
    }

    if (info.randomizerResult?.applied) {
      if (sourceCaption) {
        sourceCaption.textContent = isSlNetRom
          ? `Co-op SLNET · Randomizer ${info.randomizerResult.seed}`
          : `Randomizer · ${info.randomizerResult.seed}`;
        sourceCaption.classList.remove('hidden');
      }
      const gbaParts = [];
      if (info.randomizerResult.routesPatched > 0) gbaParts.push(`${info.randomizerResult.routesPatched} rotas`);
      if (info.randomizerResult.trainersPatched > 0) gbaParts.push(`${info.randomizerResult.trainersPatched} treinadores`);
      if (info.randomizerResult.partnersExpanded > 0) gbaParts.push(`${info.randomizerResult.partnersExpanded} duplas 2v2`);
      if (info.randomizerResult.startersPatched > 0) gbaParts.push('3 iniciais');
      const missingParts = [];
      if (this.room?.randomizer?.wildEncounters !== false && info.randomizerResult.routesPatched === 0) missingParts.push('selvagens');
      if (this.room?.randomizer?.trainers !== false && info.randomizerResult.trainersPatched === 0) missingParts.push('treinadores');
      if (this.room?.randomizer?.starters !== false && info.randomizerResult.startersPatched === 0) missingParts.push('iniciais');
      const missingNote = missingParts.length ? ` (${missingParts.join(', ')} não encontrados nesta versão)` : '';
      this.showToast(
        `Randomizer ativo — ${gbaParts.join(', ')} alterados${missingNote}.`,
        missingParts.length ? 'warning' : 'info'
      );
    } else if (isSlNetRom) {
      if (sourceCaption) {
        sourceCaption.textContent = 'Co-op · SLNET';
        sourceCaption.classList.remove('hidden');
      }
    } else if (this.room?.randomizer?.enabled && info.randomizerResult && !info.randomizerResult.applied) {
      if (sourceCaption) {
        sourceCaption.textContent = '';
        sourceCaption.classList.add('hidden');
      }
      this.showToast(
        `Aviso: não foi possível randomizar esta ROM GBA (${info.randomizerResult.reason || 'versão incompatível'}).`,
        'warning'
      );
    } else {
      this.showToast(`${romTitle} pronto para jogar.`, 'info');
    }
    this.applyShader(this.activeShaderId, { persist: false });
    this.bridge.canvas?.focus();
    this.socket.send({
      type: 'ROM_LOADED',
      romHash: info.romHash,
      romTitle
    });

    this.syncStoryCoopMode();
    this.renderRouteMonitor();
    this.renderRightPanel();
  }

  updateConnBadge(ok, state) {
    const el = document.getElementById('conn-status');
    if (el) {
      el.className = `conn-indicator ${ok ? 'conn-online' : 'conn-offline'}`;
      const label = el.querySelector('.conn-label');
      if (label) {
        label.textContent = ok
          ? 'Online'
          : state === 'unconfigured'
            ? 'Sem servidor'
            : 'Reconectando...';
      }
    }
    this._refreshDesktopServerStatus?.(ok ? 'online' : state);
  }

  syncPartyIfChanged(party) {
    const compact = party.map((m) => ({
      pid: m.pid,
      speciesId: m.speciesId,
      speciesName: m.speciesName,
      nickname: m.nickname,
      routeId: m.routeId,
      level: m.level,
      hp: m.hp,
      maxHp: m.maxHp
    }));
    const badges = this.monitor.readBadgeCount();
    const sig = JSON.stringify({ compact, badges });
    if (sig !== this.lastPartySignature) {
      this.lastPartySignature = sig;
      this.socket.send({
        type: 'RAM_SYNC',
        party: compact,
        badges
      });
    }
  }

  _readEffectiveLocalPose() {
    if (this.isNdsMode() || !this.romLoaded || !this.bridge?.isReady()) return null;
    let pose = null;
    if (this.bridge.mode !== 'WASM' || this.bridge.cachedIwramBase !== null) {
      pose = this.monitor.readPlayerPose();
    }
    if (!pose && this.slNetBridge?.detected) {
      const slPose = this.slNetBridge.getLocalPose();
      if (slPose) {
        pose = {
          mapGroup: slPose.mapGroup,
          mapNum: slPose.mapNum,
          routeId: mapCoordsToRouteId('firered', slPose.mapGroup, slPose.mapNum),
          x: slPose.x,
          y: slPose.y,
          facing: slPose.facing,
          moving: slPose.moving,
          gender: slPose.gender,
          inBattle: slPose.inBattle
        };
      }
    }
    return pose;
  }

  pollCoopPose() {
    if (this.isNdsMode() || this.link4Guest?.active || !this.romLoaded || !this.bridge.isReady() || document.hidden) return;
    if (this._coopBattleActiveAsPartner && this.localPose) return;
    const isLinkActive = Boolean(this.bridge.linkCableActive);
    if (!this._coopBattleActiveAsPartner && !isLinkActive) {
      const effectiveMemVersion =
        this.bridge.isFireRedSlNet || this.slNetBridge?.detected
          ? 'firered_slnet'
          : this.bridge.detectedLayout?.version;
      if (effectiveMemVersion && effectiveMemVersion !== this.monitor.gameVersion) {
        this.monitor.setGameVersion(effectiveMemVersion);
        this.coopOverlay.setGameVersion(effectiveMemVersion === 'firered_slnet' ? 'firered' : effectiveMemVersion);
      }
      // Aplica Text Speed = FAST e Battle Style = SET automaticamente desde os primeiros frames
      if (this.bridge.cachedIwramBase !== null || !this.monitor.appliedInitialSetDefault) {
        this.monitor.enforceFastText();
        this.monitor.enforceSetMode(null, {
          enforceContinuous: this.room?.rules?.forceSetMode !== false
        });
      }
    }
    if (!this.room) return;
    const hasSlNetPose = Boolean(this.slNetBridge?.detected && this.slNetBridge.getLocalPose());
    // Em WASM, aguarda pollRam localizar a IWRAM antes de ler pose (exceto se SLNET já fornece LOCAL_POSE via EWRAM)
    if (this.bridge.mode === 'WASM' && this.bridge.cachedIwramBase === null && !hasSlNetPose) return;

    const hasOtherPlayers = (this.room.players?.length || 0) > 1;
    const now = Date.now();
    // No Cabo Link (2 cores no mesmo heap), reduz leitura de pose para 4Hz para evitar micro-travadinhas
    if (isLinkActive && now - (this.lastLinkPosePollAt || 0) < 250) return;
    if (isLinkActive) this.lastLinkPosePollAt = now;
    const itemsTabActive = this.activeRightTab === 'items';
    // Quando jogando sozinho na sala, reduz leitura de posição para 2Hz (ou ~6Hz se aba Itens estiver aberta)
    if (!hasOtherPlayers && now - this.lastSoloPosePollAt < (itemsTabActive ? 150 : 500)) return;
    this.lastSoloPosePollAt = now;

    const pose = this._readEffectiveLocalPose();
    if (!pose) return;

    const prevRouteId = this.currentRouteId;
    const prevMapGroup = this.localPose?.mapGroup;
    const prevMapNum = this.localPose?.mapNum;
    const prevX = this.localPose?.x;
    const prevY = this.localPose?.y;
    const prevFacing = this.localPose?.facing;
    const prevInBattle = this.localPose?.inBattle;

    this.localPose = pose;
    if (this.shouldAllowCoopOverlay()) {
      this.coopOverlay.setLocalPose(pose);
    }

    if (pose.routeId !== null && pose.routeId !== undefined && pose.routeId !== this.currentRouteId) {
      this.currentRouteId = pose.routeId;
      this.renderRouteMonitor();
    }

    if (
      this.activeRightTab === 'teams' &&
      (prevRouteId !== this.currentRouteId ||
        prevMapGroup !== pose.mapGroup ||
        prevMapNum !== pose.mapNum ||
        prevInBattle !== pose.inBattle)
    ) {
      this.renderRightPanel();
    } else if (
      itemsTabActive &&
      (prevMapGroup !== pose.mapGroup ||
        prevMapNum !== pose.mapNum ||
        prevX !== pose.x ||
        prevY !== pose.y ||
        prevFacing !== pose.facing)
    ) {
      this.renderRightPanel();
    }

    if (hasOtherPlayers) {
      const badges = this.cachedBadges || 0;
      const sig = `${pose.routeId ?? ''}:${pose.mapGroup}:${pose.mapNum}:${pose.x}:${pose.y}:${pose.facing}:${pose.moving ? 1 : 0}:${pose.inBattle ? 1 : 0}:${pose.gender}:${badges}`;
      if (sig !== this.lastPoseSignature || now - this.lastPoseSentAt > 2500) {
        this.lastPoseSignature = sig;
        this.lastPoseSentAt = now;
        this.socket.send({
          type: 'PLAYER_POS',
          pose,
          badges
        });
      }
    }

    if (this.partnerStates.size > 0) {
      this.updateCoopHudStatus();
    }

    if (this._pendingAutoReleases?.length > 0 && !this._isGbaCombatActiveForAutoRelease() && this.bridge.isReady()) {
      this._flushPendingAutoReleases();
    }
  }

  handlePartnerPos(msg) {
    if (!msg?.playerId || !msg.pose) return;
    const prev = this.partnerStates.get(msg.playerId);
    const routeOrBattleChanged =
      !prev ||
      prev.pose.routeId !== msg.pose.routeId ||
      prev.pose.mapGroup !== msg.pose.mapGroup ||
      prev.pose.mapNum !== msg.pose.mapNum ||
      prev.pose.inBattle !== msg.pose.inBattle ||
      prev.badges !== (msg.badges ?? 0);

    this.partnerStates.set(msg.playerId, {
      id: msg.playerId,
      name: msg.playerName || 'Parceiro',
      pose: msg.pose,
      badges: msg.badges ?? 0,
      updatedAt: Date.now()
    });

    if (this.shouldAllowCoopOverlay()) {
      this.coopOverlay.upsertPartnerPose(msg.playerId, msg.playerName, msg.pose);
    }
    this.updateCoopHudStatus();

    if (
      this.activeRightTab === 'teams' &&
      routeOrBattleChanged
    ) {
      this.renderRightPanel();
    } else if (
      this.activeRightTab === 'items' &&
      (routeOrBattleChanged ||
        prev?.pose?.x !== msg.pose.x ||
        prev?.pose?.y !== msg.pose.y ||
        prev?.pose?.facing !== msg.pose.facing) &&
      (this._coopGuestStreaming ||
        (this.localPose &&
          msg.pose.mapGroup === this.localPose.mapGroup &&
          msg.pose.mapNum === this.localPose.mapNum))
    ) {
      this.renderRightPanel();
    }
  }

  handlePartnerLeft(msg) {
    if (!msg?.playerId) return;
    this.partnerStates.delete(msg.playerId);
    this.coopOverlay.removePartner(msg.playerId);
    this.updateCoopHudStatus();
    if (this.activeRightTab === 'teams') {
      this.renderRightPanel();
    }
  }

  updateCoopHudStatus() {
    const gbaHud = document.getElementById('coop-hud-status');
    const ndsHud = document.getElementById('nds-coop-hud-status');

    if (this.isSharedSaveStoryCoop() && this.room) {
      const sc = this.room.storyCoop || {};
      const host = this.room.players?.find((p) => p.isHost);
      const activeCtrl = this.room.players?.find((p) => p.id === sc.activeControllerId);
      let label = '';
      if (sc.doubleBattleActive) {
        label = 'Batalha em Dupla · P1 & P2';
      } else if (sc.controlMode === 'turn') {
        label = `Controle: ${activeCtrl?.name || host?.name || 'Host'}`;
      } else if (this.isStoryCoopGuest()) {
        label = this._coopGuestStreaming
          ? `Save Único (${host?.name || 'Host'}) · Controle Conjunto`
          : `Aguardando ${host?.name || 'Host'}...`;
      } else {
        label = 'Save Único · Controle Conjunto';
      }

      if (gbaHud) gbaHud.classList.add('hidden');
      if (ndsHud) {
        ndsHud.textContent = label;
        ndsHud.classList.remove('hidden');
      }
      return;
    }

    if (ndsHud) ndsHud.classList.add('hidden');
    if (!gbaHud) return;

    if (this.link4Host?.active) {
      gbaHud.textContent = `Cabo Link 4P · Host (P1 · ${this.link4Host.playerCount}P)`;
      gbaHud.classList.remove('hidden');
      return;
    }

    if (this.link4Guest?.active) {
      const modeTag = this.link4Guest.transport === 'webrtc' ? 'P2P' : 'WS';
      gbaHud.textContent = `Cabo Link 4P · Jogador ${this.link4Guest.yourSlot} (${modeTag})`;
      gbaHud.classList.remove('hidden');
      return;
    }

    if (this.bridge.linkCableActive) {
      gbaHud.textContent = this.linkSync.waitingForPartner
        ? 'Aguardando parceiro...'
        : `Cabo Link · Jogador ${this.bridge.linkLocalSlot || 1}`;
      gbaHud.classList.remove('hidden');
      return;
    }

    const now = Date.now();
    let activeSameMap = null;
    let activeElsewhere = null;

    for (const [id, p] of this.partnerStates.entries()) {
      if (now - p.updatedAt > 15000) {
        this.partnerStates.delete(id);
        continue;
      }
      const sameMap =
        this.localPose &&
        this.localPose.mapGroup === p.pose.mapGroup &&
        this.localPose.mapNum === p.pose.mapNum;
      if (sameMap) {
        activeSameMap = p;
        break;
      }
      if (!activeElsewhere) activeElsewhere = p;
    }

    if (activeSameMap) {
      gbaHud.textContent = activeSameMap.pose.inBattle
        ? `${activeSameMap.name} em batalha aqui`
        : `${activeSameMap.name} no mesmo mapa`;
      gbaHud.classList.remove('hidden');
    } else if (activeElsewhere) {
      const routeName = this.getPoseLocationName(activeElsewhere.pose);
      gbaHud.textContent = `${activeElsewhere.name} · ${routeName}`;
      gbaHud.classList.remove('hidden');
    } else {
      gbaHud.classList.add('hidden');
    }
  }

  _updateStoryCoopRomOverlays() {
    const isGuest = this.isStoryCoopGuest();
    const hostName = this.room?.players?.find((p) => p.isHost)?.name || 'Host';

    const gbaTitle = document.getElementById('gba-rom-overlay-title');
    const gbaDesc = document.getElementById('gba-rom-overlay-desc');
    const gbaBtn = document.getElementById('select-rom-btn');
    const gbaOverlay = document.getElementById('rom-overlay');

    const ndsTitle = document.getElementById('nds-rom-overlay-title');
    const ndsDesc = document.getElementById('nds-rom-overlay-desc');
    const ndsBtn = document.getElementById('select-nds-rom-btn');
    const ndsOverlay = document.getElementById('nds-rom-overlay');

    if (isGuest) {
      if (ndsTitle) ndsTitle.textContent = 'História Co-op · Save Único';
      if (ndsDesc) {
        ndsDesc.textContent = `Aguardando ${hostName} carregar a ROM .nds. Vocês vão jogar juntos no mesmo save com Batalhas em Dupla.`;
      }
      ndsBtn?.classList.add('hidden');

      if (this._coopGuestStreaming) {
        ndsOverlay?.classList.add('hidden');
      } else if (this.isNdsMode()) {
        ndsOverlay?.classList.remove('hidden');
      }
    } else {
      if (ndsTitle) ndsTitle.textContent = this.t('loadNdsRomTitle');
      if (ndsDesc) {
        ndsDesc.textContent = this.isStoryCoopHost()
          ? 'Carregue sua ROM .nds para iniciar o Save Único com Batalhas em Dupla ao vivo para sua dupla.'
          : this.t('loadNdsRomDesc');
      }
      ndsBtn?.classList.remove('hidden');
    }

    if (gbaTitle) {
      gbaTitle.textContent = this.t('loadGbaRomTitle');
    }
    if (gbaDesc) {
      if (this.isRoomCoop() || this.room?.gameVersion === 'firered') {
        gbaDesc.textContent = this.t('loadFireRedCoopDesc');
      } else if (this.room?.gameVersion === 'emerald') {
        gbaDesc.textContent = this.t('loadEmeraldDesc');
      } else {
        gbaDesc.textContent = this.t('loadGbaRomDesc');
      }
    }
    gbaBtn?.classList.remove('hidden');
    if (!this.isNdsMode() && !this.romLoaded) {
      gbaOverlay?.classList.remove('hidden');
    }
  }

  _startStoryCoopStream() {
    if (!this.isStoryCoopHost()) return;
    if (this._coopStreamTimer) return;
    this._coopStreamTimer = setInterval(() => this._captureAndSendStoryCoopFrame(), 85);
  }

  _stopStoryCoopStream({ notify = false } = {}) {
    if (this._coopStreamTimer) {
      clearInterval(this._coopStreamTimer);
      this._coopStreamTimer = null;
    }
    if (notify && this.socket?.connected && this.isStoryCoopHost()) {
      this.socket.send({ type: 'COOP_STREAM_STOP' });
    }
  }

  _encodeCanvasFrame(sourceCanvas, width, height, quality = 0.72) {
    if (!sourceCanvas) return '';
    if (!this._coopCaptureCanvas) {
      this._coopCaptureCanvas = document.createElement('canvas');
      this._coopCaptureCtx = this._coopCaptureCanvas.getContext('2d');
    }
    if (this._coopCaptureCanvas.width !== width || this._coopCaptureCanvas.height !== height) {
      this._coopCaptureCanvas.width = width;
      this._coopCaptureCanvas.height = height;
    }
    try {
      this._coopCaptureCtx.imageSmoothingEnabled = false;
      this._coopCaptureCtx.drawImage(sourceCanvas, 0, 0, width, height);
      let dataUrl = this._coopCaptureCanvas.toDataURL('image/webp', quality);
      if (!dataUrl || !dataUrl.startsWith('data:image/webp')) {
        dataUrl = this._coopCaptureCanvas.toDataURL('image/jpeg', quality);
      }
      return dataUrl;
    } catch {
      return '';
    }
  }

  _captureAndSendStoryCoopFrame() {
    if (!this.isStoryCoopHost() || !this.isNdsMode() || !this.room || document.hidden || !this.socket?.connected) return;
    const hasConnectedGuest = (this.room.players || []).some((p) => !p.isHost && p.connected);
    if (!hasConnectedGuest) return;
    if (this.socket.getBufferedAmount() > 96 * 1024) return;
    if (!this.ndsRomLoaded || !this.ndsBridge.isReady()) return;

    const topFrame = this._encodeCanvasFrame(this.ndsBridge.topCanvas, 256, 192, 0.68);
    const bottomFrame = this._encodeCanvasFrame(this.ndsBridge.bottomCanvas, 256, 192, 0.68);
    if (!topFrame || !bottomFrame) return;
    this._coopStreamSeq++;
    this.socket.send({
      type: 'COOP_STREAM_FRAME',
      console: 'nds',
      frame: topFrame,
      bottomFrame,
      seq: this._coopStreamSeq
    });
  }

  handleCoopFrame(msg) {
    if (!this.isStoryCoopGuest() || !this.isNdsMode() || msg?.console !== 'nds' || !msg?.frame) return;
    const wasStreaming = this._coopGuestStreaming;
    this._coopGuestStreaming = true;

    document.getElementById('nds-rom-overlay')?.classList.add('hidden');
    document.getElementById('nds-power-led')?.classList.add('active');
    if (!wasStreaming) {
      this.updateRoutePanelVisibility(true, true);
      this.renderRouteMonitor();
      this.updateCoopHudStatus();
    }
    const topCtx = this.ndsBridge.topCtx;
    const bottomCtx = this.ndsBridge.bottomCtx;
    if (topCtx && msg.frame) {
      this._coopGuestTopImg.onload = () => {
        topCtx.imageSmoothingEnabled = false;
        topCtx.drawImage(this._coopGuestTopImg, 0, 0, 256, 192);
      };
      this._coopGuestTopImg.src = msg.frame;
    }
    if (bottomCtx && msg.bottomFrame) {
      this._coopGuestBottomImg.onload = () => {
        bottomCtx.imageSmoothingEnabled = false;
        bottomCtx.drawImage(this._coopGuestBottomImg, 0, 0, 256, 192);
      };
      this._coopGuestBottomImg.src = msg.bottomFrame;
    }
  }

  handleCoopStreamEnded() {
    this._coopGuestStreaming = false;
    this._updateStoryCoopRomOverlays();
    this.updateCoopHudStatus();
    this.renderRightPanel();
  }

  handleCoopRemoteInput(msg) {
    if (!this.isStoryCoopHost() || !msg?.button) return;
    const btn = msg.button;
    const isDown = msg.state === 'down';
    if (this.isNdsMode()) {
      if (!this.ndsBridge.isReady()) return;
      if (isDown) {
        this._coopRemoteHeldButtons.add(btn);
        this.ndsBridge.pressButton(btn, { bypassOverride: true });
      } else {
        this._coopRemoteHeldButtons.delete(btn);
        this.ndsBridge.releaseButton(btn, { bypassOverride: true });
      }
    }
  }

  handleCoopRemoteTouch(msg) {
    if (!this.isStoryCoopHost() || !this.isNdsMode() || !this.ndsBridge.isReady()) return;
    this.ndsBridge.setRemoteTouch(msg.action, msg.x, msg.y);
  }

  handleCoopReleaseAll() {
    for (const btn of Array.from(this._coopRemoteHeldButtons)) {
      if (this.isNdsMode()) {
        this.ndsBridge.releaseButton(btn, { bypassOverride: true });
      }
    }
    this._coopRemoteHeldButtons.clear();
    if (this.isNdsMode() && this.ndsBridge.isReady()) {
      this.ndsBridge.setRemoteTouch('up', 0, 0);
    }
  }

  syncStoryCoopMode() {
    const isGuest = this.isStoryCoopGuest();
    const isHost = this.isStoryCoopHost();

    if (isGuest) {
      this._stopStoryCoopStream({ notify: false });
      const sendGuestButton = (btn, state) => {
        if (!this.socket?.connected) return;
        if (state === 'down' && !this.canLocalControlStoryCoop()) return;
        this.socket.send({ type: 'COOP_INPUT', button: btn, state });
      };
      const sendGuestTouch = (action, x, y) => {
        if (!this.socket?.connected) return;
        if (action !== 'up' && !this.canLocalControlStoryCoop()) return;
        this.socket.send({ type: 'COOP_TOUCH', action, x, y });
      };
      this.bridge.onInputOverride = null;
      this.ndsBridge.onInputOverride = sendGuestButton;
      this.ndsBridge.onTouchOverride = sendGuestTouch;
    } else if (isHost) {
      const blockedByTurn = !this.canLocalControlStoryCoop();
      const noop = () => {};
      this.bridge.onInputOverride = null;
      this.ndsBridge.onInputOverride = blockedByTurn ? noop : null;
      this.ndsBridge.onTouchOverride = blockedByTurn ? noop : null;

      if (this.ndsRomLoaded) {
        this._startStoryCoopStream();
      } else {
        this._stopStoryCoopStream({ notify: false });
      }
    } else {
      this._stopStoryCoopStream({ notify: false });
      this._coopGuestStreaming = false;
      this.ndsBridge.onInputOverride = null;
      this.ndsBridge.onTouchOverride = null;
      if (this.bridge.linkCableActive && this.linkSync.active) {
        this.bridge.onInputOverride = (btn, state) => this.linkSync.handleLocalInput(btn, state);
      } else if (!this._coopBattleActiveAsLeader && !this._coopBattleActiveAsPartner) {
        this.bridge.onInputOverride = null;
      }
    }

    this._updateStoryCoopRomOverlays();
    this.syncCoopOverlayVisibility();
    this.syncGbaDualCoopUi();
    this.updateCoopHudStatus();
  }

  // ═══════════════════════════════════════════════════════════════════════
  // Motor de História Co-op GBA (2 Personagens + Batalhas em Dupla Reais)
  // ═══════════════════════════════════════════════════════════════════════

  _getGbaBattleControlMode() {
    return this.room?.storyCoop?.battleControlMode === 'shared' ? 'shared' : 'auto';
  }

  _getMyGbaBattleSlot() {
    const ab = this.room?.storyCoop?.activeBattle;
    const rightId = ab?.rightPlayerId || this._coopBattleRightPlayerId || '';
    const leftId = ab?.leftPlayerId || this._coopBattleLeftPlayerId || '';
    if (rightId && rightId === this.playerId) return 1;
    if (leftId && leftId === this.playerId) return 0;
    if (this._coopBattleIsSlNet) {
      return this.getMe()?.isHost ? 0 : 1;
    }
    return this._coopBattleActiveAsPartner ? 1 : 0;
  }

  _applyGbaBattleInputGating() {
    if (!this.isGbaDualStoryCoop()) return;
    const mode = this._getGbaBattleControlMode();
    const mySlot = this._getMyGbaBattleSlot();
    const partnerSlot = mySlot === 0 ? 1 : 0;

    if (this._coopBattleActiveAsPartner) {
      this.bridge.onInputOverride = (btn, state) => {
        if (!this.socket?.connected) return;
        const allowed = state === 'up' || mode === 'shared' || this._coopBattleTurnSlot === mySlot;
        if (!allowed) return;
        this.socket.send({ type: 'COOP_BATTLE_INPUT', button: btn, state });
      };
      return;
    }

    if (this._coopBattleActiveAsLeader) {
      // No modo Auto-Turno, bloqueia comandos locais apenas quando for a vez do slot do Parceiro.
      // Em animações/diálogos (slot === -1) ou no próprio slot, controla normalmente.
      const blockedForPartnerTurn = mode === 'auto' && this._coopBattleTurnSlot === partnerSlot;
      this.bridge.onInputOverride = blockedForPartnerTurn ? () => {} : null;
      return;
    }

    if (!this.isSharedSaveStoryCoop()) {
      this.bridge.onInputOverride = null;
    }
  }

  _updateGbaBattleTurnBanner() {
    const banner = document.getElementById('coop-battle-turn-banner');
    if (!banner) return;

    const active = this.isGbaDualStoryCoop() && (this._coopBattleActiveAsLeader || this._coopBattleActiveAsPartner);
    if (!active) {
      banner.classList.add('hidden');
      banner.classList.remove('turn-my', 'turn-partner', 'turn-shared', 'is-my-turn', 'is-partner-turn');
      banner.textContent = '';
      return;
    }

    const mode = this._getGbaBattleControlMode();
    const ab = this.room?.storyCoop?.activeBattle;
    const mySlot = this._getMyGbaBattleSlot();
    const leaderName = ab?.leaderName || (this._coopBattleActiveAsLeader ? (this.getMe()?.name || 'P1') : 'Líder');
    const partnerName = ab?.partnerName || (this._coopBattleActiveAsPartner ? (this.getMe()?.name || 'P2') : 'Parceiro');
    const leftName = ab?.leftName || (mySlot === 0 ? (this.getMe()?.name || 'P1') : partnerName);
    const rightName = ab?.rightName || (mySlot === 1 ? (this.getMe()?.name || 'P2') : partnerName);

    banner.classList.remove('hidden', 'turn-my', 'turn-partner', 'turn-shared', 'is-my-turn', 'is-partner-turn');
    if (mode === 'shared') {
      banner.classList.add('turn-shared');
      banner.textContent = `Batalha 2v2 · Controle Livre (${leftName} & ${rightName})`;
      return;
    }

    const slot = this._coopBattleTurnSlot;
    if (slot === 0) {
      const isMine = mySlot === 0;
      banner.classList.add(isMine ? 'turn-my' : 'turn-partner', isMine ? 'is-my-turn' : 'is-partner-turn');
      banner.textContent = isMine
        ? 'Sua vez · Slot da Esquerda'
        : `Vez de ${leftName} · Esquerda`;
    } else if (slot === 1) {
      const isMine = mySlot === 1;
      banner.classList.add(isMine ? 'turn-my' : 'turn-partner', isMine ? 'is-my-turn' : 'is-partner-turn');
      banner.textContent = isMine
        ? 'Sua vez · Slot da Direita'
        : `Vez de ${rightName} · Direita`;
    } else {
      banner.classList.add('turn-shared');
      banner.textContent = this._coopBattleActiveAsLeader
        ? 'Batalha em Dupla 2v2 · Aguardando turno...'
        : `Batalha em Dupla com ${leaderName} · Aguardando sua vez...`;
    }
  }

  syncGbaDualCoopUi() {
    const armBtn = document.getElementById('coop-arm-battle-btn');
    const showArmBtn = this.isGbaDualStoryCoop() && this.romLoaded;
    if (armBtn) {
      armBtn.classList.toggle('hidden', !showArmBtn);
      armBtn.classList.toggle('armed', this._coopSquadArmed && !this._coopBattleActiveAsLeader);
      armBtn.classList.toggle('in-battle', this._coopBattleActiveAsLeader || this._coopBattleActiveAsPartner);
      if (this._coopBattleActiveAsLeader || this._coopBattleActiveAsPartner) {
        armBtn.textContent = '2v2 Ao Vivo';
        armBtn.disabled = this._coopBattleActiveAsPartner;
        armBtn.title = this._coopBattleActiveAsLeader
          ? 'Batalha em Dupla em andamento (clique para encerrar caso necessário)'
          : 'Batalha em Dupla em andamento';
      } else if (this._coopSquadArmed) {
        armBtn.textContent = 'Dupla Armada (F2)';
        armBtn.disabled = false;
        armBtn.title = 'Equipes combinadas! Entre em uma batalha ou clique para desarmar.';
      } else {
        const hasPartnerTeam = Boolean(this.partnerRawParty?.slots?.length);
        armBtn.textContent = 'Batalha 2v2 (F2)';
        armBtn.disabled = !hasPartnerTeam;
        armBtn.title = hasPartnerTeam
          ? 'Combinar sua equipe com a do parceiro para lutar 2v2 (Atalho: F2)'
          : 'Aguardando o parceiro carregar o jogo com membros na equipe';
      }
    }

    const battleCanvas = document.getElementById('coop-battle-screen');
    if (battleCanvas) {
      battleCanvas.classList.toggle('hidden', !this._coopBattleActiveAsPartner);
    }

    const ab = this.room?.storyCoop?.activeBattle;
    if (ab && (this._coopBattleActiveAsLeader || this._coopBattleActiveAsPartner)) {
      if (ab.activeTurnSlot === 0 || ab.activeTurnSlot === 1) {
        this._coopBattleTurnSlot = ab.activeTurnSlot;
      }
    }

    this._applyGbaBattleInputGating();
    this._updateGbaBattleTurnBanner();
  }

  toggleGbaCoopBattleSquad() {
    if (!this.isGbaDualStoryCoop() || !this.romLoaded) return;
    if (this._coopBattleActiveAsPartner) return;
    if (this._coopBattleActiveAsLeader) {
      this._finishGbaCoopBattleAsLeader({ aborted: false });
      return;
    }
    if (this._coopSquadArmed) {
      this.disarmGbaCoopBattleSquad({ silent: false, notify: true });
    } else {
      this.armGbaCoopBattleSquad();
    }
  }

  armGbaCoopBattleSquad() {
    if (!this.isGbaDualStoryCoop()) return false;
    if (!this.romLoaded || !this.bridge.isReady()) {
      this.showToast('Carregue seu jogo .gba primeiro.', 'warning');
      return false;
    }
    if (this._coopBattleActiveAsLeader || this._coopBattleActiveAsPartner) return false;
    if (!this.partnerRawParty?.slots?.length) {
      this.showToast('Aguarde seu parceiro entrar no jogo com membros na equipe.', 'warning');
      return false;
    }

    const rawLocal = this.monitor.readRawParty();
    if (!rawLocal?.slots?.length) {
      this.showToast('Entre no jogo com pelo menos 1 membro na equipe antes de armar a dupla.', 'warning');
      return false;
    }

    const built = buildCoopMergedParty(rawLocal.slots, this.partnerRawParty.slots, rawLocal.trainerId);
    if (!built) {
      this.showToast('Não foi possível montar a equipe em dupla agora.', 'warning');
      return false;
    }

    // Marca PIDs do parceiro ANTES de escrever na equipe para não disparar falso evento de captura
    this.monitor.setInjectedPartnerPids(built.manifest.injectedPartnerPids);
    const wrote = this.monitor.writeRawParty(built.mergedBytes, built.mergedCount);
    if (!wrote) {
      this.monitor.setInjectedPartnerPids([]);
      this.showToast('Não foi possível preparar a equipe em dupla no emulador.', 'danger');
      return false;
    }

    this._coopSquadArmed = true;
    this._coopBattleManifest = built.manifest;
    this._coopBattleSummary = built.summary;

    this.socket.send({
      type: 'COOP_BATTLE_ARM',
      armed: true,
      leaderMons: built.summary.leaderMons,
      partnerMons: built.summary.partnerMons
    });

    this.syncGbaDualCoopUi();
    this.updateCoopHudStatus();
    this.renderRightPanel();
    this.showToast(
      `Dupla armada com ${this.partnerRawParty.playerName}! Inicie a batalha contra um Treinador ou Ginásio para lutar 2v2.`,
      'info'
    );
    return true;
  }

  disarmGbaCoopBattleSquad({ silent = false, notify = true } = {}) {
    if (!this._coopSquadArmed && !this._coopBattleManifest) return false;

    if (this._coopBattleManifest && this.bridge.isReady()) {
      const currentRaw = this.monitor.readRawParty();
      const restored = extractCoopBattleResults(currentRaw?.slots || [], this._coopBattleManifest);
      if (restored) {
        this.monitor.writeRawParty(restored.restoredLeaderBytes, restored.restoredLeaderCount);
      }
    }

    this.monitor.setInjectedPartnerPids([]);
    this._coopSquadArmed = false;
    this._coopBattleManifest = null;
    this._coopBattleSummary = null;
    this._lastRawPartySig = '';

    if (notify && this.socket?.connected) {
      this.socket.send({ type: 'COOP_BATTLE_ARM', armed: false });
    }

    this.syncGbaDualCoopUi();
    this.updateCoopHudStatus();
    this.renderRightPanel();
    if (!silent) {
      this.showToast('Dupla desarmada e sua equipe original foi restaurada.', 'info');
    }
    return true;
  }

  _startGbaCoopBattleAsLeader(opts = {}) {
    const isSlNet = Boolean(opts?.slNet && this._slNetBattleManifest);
    if (!isSlNet && (!this._coopSquadArmed || !this._coopBattleManifest)) return;
    if (this._coopBattleActiveAsLeader) return;

    this._coopBattleActiveAsLeader = true;
    this._coopBattleIsSlNet = isSlNet;
    this._coopBattleLeftPlayerId = opts?.leftPlayerId || this.playerId;
    this._coopBattleRightPlayerId = opts?.rightPlayerId || '';
    if (opts?.summary) {
      this._coopBattleSummary = opts.summary;
    }
    this._coopBattleTurnTracker = {};
    this._coopBattleTurnSlot = -1;
    this._coopBattleSeq = 0;

    this.socket.send({
      type: 'COOP_BATTLE_START',
      leftPlayerId: this._coopBattleLeftPlayerId,
      rightPlayerId: this._coopBattleRightPlayerId,
      leaderMons: this._coopBattleSummary?.leaderMons || [],
      partnerMons: this._coopBattleSummary?.partnerMons || []
    });

    if (this._coopBattleLoopTimer) clearInterval(this._coopBattleLoopTimer);
    this._coopBattleLoopTimer = setInterval(() => this._tickGbaCoopBattleLeader(), 50);

    this.syncGbaDualCoopUi();
    this.updateCoopHudStatus();
    this.renderRightPanel();
  }

  _tickGbaCoopBattleLeader() {
    if (!this._coopBattleActiveAsLeader || !this.bridge.isReady() || !this.socket?.connected) return;

    if (this._coopBattleIsSlNet) {
      if (!this.slNetBridge?.isInCoopBattle()) {
        this._finishGbaCoopBattleAsLeader({ aborted: false });
        this.slNetBridge?.setSingleTruthBattle(false);
        return;
      }
      if (this._slNetBattleManifest?.injectedPartnerPids?.length) {
        const rawNow = this.monitor.readRawParty();
        if (rawNow?.slots?.length) {
          const pidSet = new Set(this._slNetBattleManifest.injectedPartnerPids);
          for (const slot of rawNow.slots) {
            if (slot && pidSet.has(slot.pid)) {
              this._slNetBattleLatestPartnerSlots.set(slot.pid, slot);
            }
          }
        }
      }
    }

    const turn = this.monitor.detectDoubleBattleTurn(this._coopBattleTurnTracker);
    if (turn.detected && turn.slot !== this._coopBattleTurnSlot) {
      this._coopBattleTurnSlot = turn.slot;
      this.socket.send({
        type: 'COOP_BATTLE_TURN',
        slot: turn.slot
      });
      this._applyGbaBattleInputGating();
      this._updateGbaBattleTurnBanner();
    }

    if (document.hidden || this.socket.getBufferedAmount() > 96 * 1024) return;
    const gbaCanvas = document.getElementById('gba-screen') || this.bridge.canvas;
    const frame = this._encodeCanvasFrame(gbaCanvas, 240, 160, 0.72);
    if (!frame) return;
    this._coopBattleSeq++;
    this.socket.send({
      type: 'COOP_BATTLE_FRAME',
      frame,
      seq: this._coopBattleSeq
    });
  }

  _finishGbaCoopBattleAsLeader({ aborted = false } = {}) {
    if (this._coopBattleLoopTimer) {
      clearInterval(this._coopBattleLoopTimer);
      this._coopBattleLoopTimer = null;
    }

    const isSlNet = this._coopBattleIsSlNet;
    const manifest = this._coopBattleManifest;
    const slNetManifest = this._slNetBattleManifest;
    const latestPartnerSlots = this._slNetBattleLatestPartnerSlots;

    this._coopBattleActiveAsLeader = false;
    this._coopBattleIsSlNet = false;
    this._coopSquadArmed = false;
    this._coopBattleManifest = null;
    this._slNetBattleManifest = null;
    this._slNetPendingLeaderStart = null;
    this._slNetBattleLatestPartnerSlots = new Map();
    this._coopBattleSummary = null;
    this._coopBattleLeftPlayerId = '';
    this._coopBattleRightPlayerId = '';
    this._coopBattleTurnSlot = -1;
    this._coopBattleTurnTracker = {};
    this.slNetBridge?.setSingleTruthBattle(false);
    this.handleCoopReleaseAll();

    let partnerUpdates = [];
    if (isSlNet) {
      if (!aborted && slNetManifest?.entries?.length) {
        if (this.bridge.isReady()) {
          const postRaw = this.monitor.readRawParty();
          const pidSet = new Set(slNetManifest.injectedPartnerPids || []);
          for (const slot of postRaw?.slots || []) {
            if (slot && pidSet.has(slot.pid)) {
              latestPartnerSlots.set(slot.pid, slot);
            }
          }
        }
        partnerUpdates = extractSlNetPartnerUpdates(latestPartnerSlots, slNetManifest.entries);
      }
    } else if (manifest && this.bridge.isReady()) {
      const postRaw = this.monitor.readRawParty();
      const extracted = extractCoopBattleResults(postRaw?.slots || [], manifest);
      if (extracted) {
        this.monitor.writeRawParty(extracted.restoredLeaderBytes, extracted.restoredLeaderCount);
        partnerUpdates = aborted ? [] : extracted.partnerUpdates;
      }
    }

    this.monitor.setInjectedPartnerPids([]);
    this._lastRawPartySig = '';
    this._lastStoryProgressSig = '';

    if (this.socket?.connected) {
      this.socket.send({
        type: 'COOP_BATTLE_END',
        partnerUpdates
      });
      // Envia imediatamente as flags de treinadores derrotados, insígnias e party atualizada para o parceiro
      setTimeout(() => this._syncLocalStoryProgressToServer({ force: true }), 250);
      setTimeout(() => this._syncLocalRawPartyToServer(), 320);
    }

    this.syncGbaDualCoopUi();
    this.updateCoopHudStatus();
    this.renderRightPanel();
    this._flushPendingAutoReleases();
    this.showToast(
      aborted
        ? 'Batalha em Dupla encerrada e equipes restauradas.'
        : 'Batalha em Dupla concluída! EXP, HP e progresso sincronizados para os dois jogadores.',
      'info'
    );
  }

  _cleanupGbaCoopBattleLocal({ restoreParty = true, notify = false } = {}) {
    if (this._coopBattleLoopTimer) {
      clearInterval(this._coopBattleLoopTimer);
      this._coopBattleLoopTimer = null;
    }
    if (!this._coopBattleIsSlNet && restoreParty && this._coopBattleManifest && this.bridge?.isReady()) {
      const currentRaw = this.monitor.readRawParty();
      const restored = extractCoopBattleResults(currentRaw?.slots || [], this._coopBattleManifest);
      if (restored) {
        this.monitor.writeRawParty(restored.restoredLeaderBytes, restored.restoredLeaderCount);
      }
    }
    if (this._coopBattleActiveAsPartner) {
      this.bridge?.resume();
    }
    this.slNetBridge?.setSingleTruthBattle(false);
    this.monitor?.setInjectedPartnerPids([]);
    this._coopSquadArmed = false;
    this._coopBattleManifest = null;
    this._slNetBattleManifest = null;
    this._slNetPendingLeaderStart = null;
    this._slNetBattleLatestPartnerSlots = new Map();
    this._coopBattleSummary = null;
    this._coopBattleActiveAsLeader = false;
    this._coopBattleActiveAsPartner = false;
    this._coopBattleIsSlNet = false;
    this._coopBattleLeftPlayerId = '';
    this._coopBattleRightPlayerId = '';
    this._coopBattleTurnSlot = -1;
    this._coopBattleTurnTracker = {};
    if (notify && this.socket?.connected) {
      this.socket.send({ type: 'COOP_BATTLE_END', partnerUpdates: [] });
    }
    if (!this.isSharedSaveStoryCoop() && !this.bridge?.linkCableActive && this.bridge) {
      this.bridge.onInputOverride = null;
    }
    this.syncGbaDualCoopUi();
  }

  _syncLocalRawPartyToServer() {
    if (!this.isGbaDualStoryCoop() || !this.romLoaded || !this.bridge.isReady() || !this.socket?.connected) return;
    if (this._coopSquadArmed || this._coopBattleActiveAsLeader || this._coopBattleActiveAsPartner) return;
    const raw = this.monitor.readRawParty();
    if (!raw?.slots?.length) return;

    const compactSlots = raw.slots.map((s) => ({
      originalIndex: s.originalIndex,
      pid: s.pid,
      otId: s.otId,
      speciesId: s.speciesId,
      speciesName: s.speciesName,
      nickname: s.nickname,
      level: s.level,
      hp: s.hp,
      maxHp: s.maxHp,
      rawBase64: s.rawBase64
    }));

    const sig = compactSlots.map((s) => `${s.pid}:${s.level}:${s.hp}:${s.rawBase64.slice(0, 16)}:${s.rawBase64.slice(-12)}`).join('|');
    if (sig === this._lastRawPartySig) return;
    this._lastRawPartySig = sig;
    this.socket.send({
      type: 'COOP_PARTY_SYNC',
      slots: compactSlots
    });
  }

  _syncLocalStoryProgressToServer({ force = false } = {}) {
    if (!this.isGbaDualStoryCoop() || !this.romLoaded || !this.bridge.isReady() || !this.socket?.connected) return;
    if (this._coopBattleActiveAsLeader || this._coopBattleActiveAsPartner) return;

    const localProg = this.monitor.readStoryProgressFlags();
    if (!localProg) return;

    // Aplica qualquer progresso já acumulado na sala no save local antes de reenviar
    const roomProg = this.room?.storyCoop?.progressSync;
    let effectiveFlags = localProg.trainerFlags;
    let effectiveBadgeMask = localProg.badgeMask;
    if (roomProg && (roomProg.trainerFlagsHex || roomProg.badgeMask)) {
      const merged = mergeStoryProgressFlags(localProg, roomProg);
      if (merged.changed) {
        this.monitor.writeStoryProgressFlags(merged.trainerFlags, merged.badgeMask);
      }
      effectiveFlags = merged.trainerFlags;
      effectiveBadgeMask = merged.badgeMask;
    }

    const hex = bytesToHex(effectiveFlags);
    const sig = `${effectiveBadgeMask}:${hex}`;
    if (!force && sig === this._lastStoryProgressSig) return;
    this._lastStoryProgressSig = sig;

    this.socket.send({
      type: 'COOP_STORY_PROGRESS',
      trainerFlagsHex: hex,
      badgeMask: effectiveBadgeMask
    });
  }

  handlePartnerPartySync(msg) {
    if (!msg?.playerId || msg.playerId === this.playerId) return;
    this.partnerRawParty = {
      playerId: msg.playerId,
      playerName: msg.playerName || 'Parceiro',
      slots: Array.isArray(msg.slots) ? msg.slots : []
    };
    this.syncGbaDualCoopUi();
    if (this.activeRightTab === 'teams') {
      this.renderRightPanel();
    }
  }

  handleCoopStoryProgress(msg) {
    if (!this.isGbaDualStoryCoop() || !this.romLoaded || !this.bridge.isReady()) return;
    if (this._coopBattleActiveAsLeader || this._coopBattleActiveAsPartner) return;
    const localProg = this.monitor.readStoryProgressFlags();
    if (!localProg) return;

    const merged = mergeStoryProgressFlags(localProg, {
      trainerFlags: hexToBytes(msg?.trainerFlagsHex || '', localProg.trainerFlags.length),
      badgeMask: msg?.badgeMask || 0
    });
    if (merged.changed) {
      const wrote = this.monitor.writeStoryProgressFlags(merged.trainerFlags, merged.badgeMask);
      if (wrote) {
        this._lastStoryProgressSig = `${merged.badgeMask}:${merged.trainerFlagsHex}`;
      }
    }
  }

  handleCoopBattleArmed(msg) {
    if (!this.isGbaDualStoryCoop() || !msg || msg.leaderId === this.playerId) return;
    if (msg.armed) {
      this.showToast(
        `${msg.leaderName} armou a Batalha em Dupla 2v2! Assim que entrar em combate, sua tela vai sincronizar automaticamente.`,
        'info'
      );
    }
    this.syncGbaDualCoopUi();
    if (this.activeRightTab === 'teams') {
      this.renderRightPanel();
    }
  }

  handleCoopBattleStarted(msg) {
    if (!this.isGbaDualStoryCoop() || !msg || msg.leaderId === this.playerId) return;

    this._slNetPendingLeaderStart = null;
    if (this._coopBattleActiveAsLeader) {
      this._cleanupGbaCoopBattleLocal({ restoreParty: !this._coopBattleIsSlNet, notify: false });
    } else if (this._coopSquadArmed) {
      this.disarmGbaCoopBattleSquad({ silent: true, notify: false });
    }

    this.slNetBridge?.setSingleTruthBattle(false);
    this._coopBattleIsSlNet = Boolean(this.slNetBridge?.detected || this.bridge?.isFireRedSlNet);
    this._coopBattleLeftPlayerId = msg.leftPlayerId || msg.leaderId || '';
    this._coopBattleRightPlayerId = msg.rightPlayerId || msg.partnerId || this.playerId;
    if (!this.localPose) {
      const preBattlePose = this._readEffectiveLocalPose();
      if (preBattlePose) this.localPose = preBattlePose;
    }
    this._coopBattleActiveAsPartner = true;
    this._coopBattleTurnSlot = typeof msg.activeTurnSlot === 'number' ? msg.activeTurnSlot : -1;
    this.bridge.pause();

    const battleCanvas = document.getElementById('coop-battle-screen');
    if (battleCanvas) {
      battleCanvas.classList.remove('hidden');
      this._coopBattleCtx = battleCanvas.getContext('2d');
    }

    const mySideLabel = this._getMyGbaBattleSlot() === 0 ? 'esquerda' : 'direita';
    this.syncGbaDualCoopUi();
    this.updateCoopHudStatus();
    this.renderRightPanel();
    this.showToast(
      `Batalha em Dupla 2v2 iniciada com ${msg.leaderName}! Você controla o slot da ${mySideLabel}.`,
      'info'
    );
  }

  handleCoopBattleFrame(msg) {
    if (!this._coopBattleActiveAsPartner || !msg?.frame) return;
    if (typeof msg.activeTurnSlot === 'number' && msg.activeTurnSlot !== this._coopBattleTurnSlot) {
      this._coopBattleTurnSlot = msg.activeTurnSlot;
      this._applyGbaBattleInputGating();
      this._updateGbaBattleTurnBanner();
    }
    if (this._coopBattleImg.src !== msg.frame) {
      this._coopBattleImg.src = msg.frame;
    }
  }

  handleCoopBattleTurnUpdate(msg) {
    if (!this.isGbaDualStoryCoop()) return;
    if (!this._coopBattleActiveAsLeader && !this._coopBattleActiveAsPartner) return;
    this._coopBattleTurnSlot = msg?.slot === 0 || msg?.slot === 1 ? msg.slot : -1;
    this._applyGbaBattleInputGating();
    this._updateGbaBattleTurnBanner();
  }

  handleCoopBattleRemoteInput(msg) {
    if (!this._coopBattleActiveAsLeader || !msg?.button || !this.bridge.isReady()) return;
    const btn = msg.button;
    const isDown = msg.state === 'down';
    if (isDown) {
      this._coopRemoteHeldButtons.add(btn);
      this.bridge.pressGbaButton(btn);
    } else {
      this._coopRemoteHeldButtons.delete(btn);
      this.bridge.releaseGbaButton(btn);
    }
  }

  handleCoopBattleSyncBack(msg) {
    if (!this._coopBattleActiveAsPartner) return;
    this._coopBattleActiveAsPartner = false;
    this._coopBattleIsSlNet = false;
    this._coopBattleLeftPlayerId = '';
    this._coopBattleRightPlayerId = '';
    this._coopBattleTurnSlot = -1;
    this.bridge.onInputOverride = null;

    const battleCanvas = document.getElementById('coop-battle-screen');
    battleCanvas?.classList.add('hidden');
    this.bridge.resume();

    let applied = 0;
    if (Array.isArray(msg?.partnerUpdates) && msg.partnerUpdates.length > 0 && this.bridge.isReady()) {
      applied = this.monitor.applyPartnerBattleUpdates(msg.partnerUpdates);
      this._lastRawPartySig = '';
      this.lastPartySignature = '';
    }

    if (this.socket?.connected) {
      setTimeout(() => {
        this._syncLocalStoryProgressToServer({ force: true });
        this._syncLocalRawPartyToServer();
      }, 200);
    }

    this.syncGbaDualCoopUi();
    this.updateCoopHudStatus();
    this.renderRightPanel();
    this._flushPendingAutoReleases();

    if (msg?.aborted) {
      this.showToast('Batalha em Dupla encerrada pelo parceiro. Seu jogo foi retomado.', 'warning');
    } else if (applied > 0) {
      this.showToast(
        `Batalha 2v2 concluída! ${applied} membro(s) atualizado(s) no seu save com o EXP e HP da luta.`,
        'info'
      );
    } else {
      this.showToast('Batalha 2v2 concluída! Seu jogo foi retomado.', 'info');
    }
  }

  pollRam() {
    if (document.hidden) return;
    if (!this.room) {
      if (!this.isNdsMode() && this.romLoaded && this.bridge.isReady() && !this.bridge.linkCableActive) {
        const effectiveMemVersion =
          this.bridge.isFireRedSlNet || this.slNetBridge?.detected
            ? 'firered_slnet'
            : this.bridge.detectedLayout?.version;
        if (effectiveMemVersion && effectiveMemVersion !== this.monitor.gameVersion) {
          this.monitor.setGameVersion(effectiveMemVersion);
        }
        this.monitor.enforceFastText();
        this.monitor.enforceSetMode(null, { enforceContinuous: true });
      }
      return;
    }
    if (this.isStoryCoopGuest()) {
      if (!this.isNdsMode() && this.romLoaded && this.bridge.isReady() && !this.bridge.linkCableActive) {
        this.monitor.enforceFastText();
        this.monitor.enforceSetMode(null, {
          enforceContinuous: this.room?.rules?.forceSetMode !== false
        });
      }
      return;
    }

    if (this.isNdsMode()) {
      if (!this.ndsRomLoaded || !this.ndsBridge.isReady()) return;
      const routeNameMap = this.getRouteNameMap(this.getActiveGameVersion());
      const state = this.gen5Monitor.tick({
        onNewCapture: (mon) => {
          this.socket.send({
            type: 'ROUTE_ENCOUNTER',
            routeId: mon.routeId,
            routeName: routeNameMap.get(mon.routeId) || `Rota #${mon.routeId}`,
            status: 'CAPTURED',
            pokemon: mon
          });
        },
        onNicknameChanged: (mon) => {
          this.socket.send({
            type: 'NICKNAME_SET',
            routeId: mon.routeId,
            pid: mon.pid,
            nickname: mon.nickname
          });
        },
        onPokemonFainted: (mon) => {
          this.socket.send({
            type: 'POKEMON_FAINTED',
            routeId: mon.routeId,
            pid: mon.pid,
            speciesName: mon.speciesName,
            nickname: mon.nickname
          });
        },
        onBattleDefeat: (info) => {
          const routeName = routeNameMap.get(info.currentRouteId) || '';
          this.socket.send({
            type: 'BATTLE_DEFEAT',
            routeName
          });
          if (this.room?.rules?.resetSaveOnDefeat) {
            this.handleAutomaticBattleDefeatReset();
          }
        }
      }, this.room?.rules || {});

      if (state) {
        if (state.currentRouteId !== null && state.currentRouteId !== undefined && state.currentRouteId !== this.currentRouteId) {
          this.currentRouteId = state.currentRouteId;
          this.renderRouteMonitor();
        }
        if (Array.isArray(state.party) && state.party.length > 0) {
          const compact = state.party.map((m) => ({
            pid: m.pid,
            speciesId: m.speciesId,
            speciesName: m.speciesName,
            nickname: m.nickname,
            routeId: m.routeId,
            level: m.level,
            hp: m.hp,
            maxHp: m.maxHp
          }));
          const badges = typeof state.badges === 'number' ? state.badges : (this.cachedBadges || 0);
          this.cachedBadges = badges;
          const sig = JSON.stringify({ compact, badges });
          if (sig !== this.lastPartySignature) {
            this.lastPartySignature = sig;
            this.socket.send({
              type: 'RAM_SYNC',
              party: compact,
              badges
            });
          }
        }
      }
      return;
    }

    if (this.link4Guest?.active || !this.romLoaded || !this.bridge.isReady()) return;
    if (this.isGbaDualStoryCoop() && this._coopBattleActiveAsPartner) return;
    if (
      this.bridge.linkCableActive &&
      this.bridge.cachedEwramBase !== null &&
      this.bridge.cachedIwramBase !== null
    ) {
      const nowRam = Date.now();
      if (nowRam - (this.lastLinkRamPollAt || 0) < 1500) return;
      this.lastLinkRamPollAt = nowRam;
    }
    const effectiveMemVersion =
      this.bridge.isFireRedSlNet || this.slNetBridge?.detected
        ? 'firered_slnet'
        : this.bridge.detectedLayout?.version;
    if (effectiveMemVersion && effectiveMemVersion !== this.monitor.gameVersion) {
      this.monitor.setGameVersion(effectiveMemVersion);
      this.coopOverlay.setGameVersion(effectiveMemVersion === 'firered_slnet' ? 'firered' : effectiveMemVersion);
    }
    const slNetInBattle = Boolean(this.slNetBridge?.isInCoopBattle());
    this.monitor.setSlNetCoopBattleActive(slNetInBattle);
    const routeNameMap = this.getRouteNameMap(this.getActiveGameVersion());

    const state = this.monitor.tick(this.room.rules, {
      onViolation: (detail) => {
        this.socket.send({ type: 'RULE_VIOLATION', detail });
      },
      onNewCapture: (mon) => {
        this.socket.send({
          type: 'ROUTE_ENCOUNTER',
          routeId: mon.routeId,
          routeName: routeNameMap.get(mon.routeId) || `Rota #${mon.routeId}`,
          status: 'CAPTURED',
          pokemon: mon
        });
      },
      onNicknameChanged: (mon) => {
        this.socket.send({
          type: 'NICKNAME_SET',
          routeId: mon.routeId,
          pid: mon.pid,
          nickname: mon.nickname
        });
      },
      onPokemonFainted: (mon) => {
        this.socket.send({
          type: 'POKEMON_FAINTED',
          routeId: mon.routeId,
          pid: mon.pid,
          speciesName: mon.speciesName,
          nickname: mon.nickname
        });
      },
      onPokemonReleased: (meta) => {
        this.socket.send({
          type: 'POKEMON_RELEASED',
          routeId: meta.routeId,
          speciesName: meta.speciesName,
          nickname: meta.nickname
        });
      },
      onBattleDefeat: (info) => {
        const routeName = routeNameMap.get(info.currentRouteId) || '';
        this.socket.send({
          type: 'BATTLE_DEFEAT',
          routeName
        });
        if (this.room?.rules?.resetSaveOnDefeat) {
          this.handleAutomaticBattleDefeatReset();
        }
      }
    });

    if (state) {
      const effectiveRouteId =
        state.currentRouteId !== null && state.currentRouteId !== undefined
          ? state.currentRouteId
          : (this._readEffectiveLocalPose()?.routeId ?? null);
      if (effectiveRouteId !== null && effectiveRouteId !== undefined && effectiveRouteId !== this.currentRouteId) {
        this.currentRouteId = effectiveRouteId;
        this.renderRouteMonitor();
        if (this.activeRightTab === 'teams' || this.activeRightTab === 'items') {
          this.renderRightPanel();
        }
      }

      if (this.isStoryCoopHost() && Boolean(state.isDoubleBattle) !== this._lastDoubleBattleActive) {
        this._lastDoubleBattleActive = Boolean(state.isDoubleBattle);
        this.socket.send({
          type: 'COOP_BATTLE_STATE',
          doubleBattleActive: this._lastDoubleBattleActive
        });
      }

      if (this.bridge.mode === 'WASM') {
        this.cachedBadges = this.monitor.readBadgeCount();
        const ownParty = state.party.filter((m) => {
          if (this.monitor.injectedPartnerPids?.size && this.monitor.injectedPartnerPids.has(m.pid)) {
            return false;
          }
          if (slNetInBattle && !this.monitor.knownPids.has(m.pid)) {
            return false;
          }
          return true;
        });
        this._localPartyDetailed = ownParty;
        this.syncPartyIfChanged(ownParty);
        if (this.activeRightTab === 'stats' && !state.inBattle && !slNetInBattle) {
          const statsSig = ownParty
            .map((m) => `${m.pid}:${m.level}:${m.hp}:${m.evTotal || 0}:${m.ivTotal || 0}`)
            .join('|');
          if (statsSig !== this._lastStatsTabSig) {
            this._lastStatsTabSig = statsSig;
            this.renderRightPanel();
          }
        }
        if (this.activeRightTab === 'items' && !state.inBattle && !slNetInBattle) {
          const fb = this.monitor.readSaveFlagsBlock();
          if (fb) {
            let h = 2166136261 >>> 0;
            for (let i = 0; i < fb.length; i += 1) {
              h = Math.imul(h ^ fb[i], 16777619) >>> 0;
            }
            if (h !== this._lastItemsFlagsHash) {
              this._lastItemsFlagsHash = h;
              this.renderRightPanel();
            }
          }
        }
        if (this.isGbaDualStoryCoop() && !state.inBattle && !slNetInBattle && !this._coopBattleActiveAsLeader && !this._coopBattleActiveAsPartner) {
          this._syncLocalRawPartyToServer();
          this._syncLocalStoryProgressToServer();
        }
        if (!state.inBattle && !slNetInBattle && !this._coopBattleActiveAsLeader && !this._coopBattleActiveAsPartner) {
          this._flushPendingAutoReleases();
        }
      }
    }
  }

  handleRoomState(room, evt) {
    const roomChanged = this.lastRoomId !== room.id;
    this.room = room;
    this.lastRoomId = room.id;

    const roomConsole = room.console || (isNdsGameVersion(room.gameVersion) ? 'nds' : 'gba');
    const consoleChanged = this.activeConsole !== roomConsole;
    this.applyConsoleMode(roomConsole);

    if (roomConsole === 'gba') {
      const targetVersion =
        this.bridge.isFireRedSlNet ||
        this.slNetBridge?.detected ||
        this.bridge.detectedLayout?.version === 'firered_slnet'
          ? 'firered_slnet'
          : (this.romCatalog?.header?.gameVersion || this.bridge.detectedLayout?.version || room.gameVersion);
      this.bridge.preferredGameVersion = targetVersion;
      this.monitor.setGameVersion(targetVersion);
      this.coopOverlay.setGameVersion(targetVersion === 'firered_slnet' ? 'firered' : targetVersion);
    }

    const me = this.getMe();
    const joinMode = this._pendingAuditJoinMode;
    this._pendingAuditJoinMode = 'rejoin';
    this._sessionAuditLog = this.sessionAuditTracker.filterForRoom(room.id, room.auditLog, {
      includeInitial: roomChanged && joinMode === 'create',
      keepFreshJoinForName: roomChanged && joinMode === 'join' ? me?.name || '' : ''
    });

    if (roomChanged || consoleChanged) {
      if (this.isLink4Active()) {
        this.stopLink4Local({ notifyServer: false, reloadSinglePlayer: false });
      }
      this._cleanupGbaCoopBattleLocal({ restoreParty: true, notify: false });
      this.partnerRawParty = null;
      this._lastRawPartySig = '';
      this._lastStoryProgressSig = '';
      this.lastPartySignature = '';
      this.lastPoseSignature = '';
      this._coopGuestStreaming = false;
      this._coopGuestGbaCtx = null;
      this._lastLinkCableActive = false;
      this._lastDoubleBattleActive = false;
      this._pendingAutoReleases = [];
      this.partnerStates.clear();
      this.coopOverlay.clearPartners();
      this.monitor.resetTracking();
      this.gen5Monitor.resetTracking();
      if (roomConsole === 'nds') {
        this.gen5Monitor.setGameVersion(room.gameVersion || 'bw');
        this.updateRoutePanelVisibility(this.ndsRomLoaded, this.ndsRomLoaded);
      } else {
        this.updateRoutePanelVisibility(this.romLoaded, this.romLoaded);
      }
    }

    // Reanuncia ROM local se o servidor limpou romHash numa reconexão transitória (evita loop com assinatura)
    if (me) {
      const localHasRom = roomConsole === 'nds' ? this.ndsBridge.isReady() : this.bridge.isReady();
      if (localHasRom && !me.romHash && this.socket?.connected) {
        const now = Date.now();
        if (!this._lastRomReannounceAt || now - this._lastRomReannounceAt > 1500) {
          this._lastRomReannounceAt = now;
          this.socket.send({
            type: 'ROM_LOADED',
            romHash: (roomConsole === 'nds' ? this.ndsBridge.romHash : this.bridge.romHash) || 'loaded',
            romTitle:
              roomConsole === 'nds'
                ? (this.ndsBridge.romHeader?.gameName || this.ndsBridge.romName)
                : (this.romCatalog?.header?.gameName || this.bridge.romName)
          });
        }
      }
    }

    const isCoop = this.isRoomCoop();
    const consoleLabel = roomConsole === 'nds' ? 'DS' : 'GBA';
    const gameLabel = GAME_VERSION_LABELS[room.gameVersion] || room.gameVersion;
    const fixedCode = room.roomCode || room.displayName || room.id;
    if (fixedCode && !/^[0-9a-f]{16}$/i.test(fixedCode)) {
      localStorage.setItem('sl_last_room', fixedCode);
      sessionStorage.setItem('sl_tab_room_id', fixedCode);
      if (this.lastRoomJoinPassword) {
        sessionStorage.setItem('sl_tab_room_password', this.lastRoomJoinPassword);
      } else {
        sessionStorage.removeItem('sl_tab_room_password');
      }
      this.socket.lastJoinPayload = {
        type: 'JOIN_ROOM',
        mode: 'join',
        playerId: this.playerId,
        playerName: me?.name || localStorage.getItem('sl_player_name') || 'Treinador',
        roomId: fixedCode,
        password: this.lastRoomJoinPassword || ''
      };
    }

    if (this._autoRejoinAttempted) {
      this._autoRejoinAttempted = false;
      document.getElementById('lobby-modal')?.classList.add('hidden');
    }

    if (roomChanged || consoleChanged) {
      this._tryAutoRestoreCachedRom(roomConsole, fixedCode);
    }

    if (this.pendingLobbySubmit) {
      this.pendingLobbySubmit = false;
      this.pendingEnterRoomCode = '';
      this._editFormDirty = false;
      if (this._editSaveTimer) {
        clearTimeout(this._editSaveTimer);
        this._editSaveTimer = null;
      }
      const saveBtn = document.getElementById('edit-save-btn');
      if (saveBtn) {
        saveBtn.disabled = !me?.isHost;
        saveBtn.textContent = 'Salvar Alterações';
      }
      this.setLobbyError('');
      document.getElementById('lobby-modal')?.classList.add('hidden');
      if (evt?.kind === 'ROOM_UPDATED') {
        this.showToast('Alterações da sala salvas.', 'info');
      }
    }

    document.getElementById('close-lobby-btn')?.classList.remove('hidden');
    const editTabBtn = document.querySelector('#lobby-mode-tabs .lobby-mode-btn[data-lobby-mode="edit"]');
    if (editTabBtn) {
      editTabBtn.disabled = false;
      editTabBtn.title = '';
    }
    if (this.lobbyMode === 'edit' && !document.getElementById('lobby-modal')?.classList.contains('hidden')) {
      this.populateEditRoomForm({ force: evt?.kind === 'ROOM_UPDATED' });
    } else if (this.lobbyMode === 'my-rooms') {
      this.renderMyRoomsList();
    }

    document.getElementById('header-room-title').textContent = fixedCode;
    document.getElementById('header-format-badge').textContent =
      room.format === 'coop2_story' || room.formatMeta?.isStoryCoop
        ? 'Modo Cooperativo'
        : `${room.formatMeta.label} (${consoleLabel} · ${gameLabel})`;
    this.updateRandomizerUiNotes();

    const teamBadge = document.getElementById('header-team-badge');
    const teamSep = document.getElementById('header-team-sep');
    if (isCoop || !me || !me.team) {
      teamBadge?.classList.add('hidden');
      teamSep?.classList.add('hidden');
    } else {
      teamBadge.textContent = `Time ${me.team} · ${me.name}`;
      teamBadge.classList.remove('hidden');
      teamSep?.classList.remove('hidden');
    }

    const rightGroupTab = document.getElementById('right-tab-group-btn');
    if (rightGroupTab) {
      rightGroupTab.textContent = isCoop ? this.t('rightTabCoop') : this.t('rightTabTeams');
    }

    const nextRandSig = JSON.stringify(normalizeRandomizerConfig(room.randomizer));
    const randChanged = Boolean(this._lastRandomizerSig && this._lastRandomizerSig !== nextRandSig && !roomChanged);
    this._lastRandomizerSig = nextRandSig;
    if (randChanged) {
      this._gen5RandRoutesCache = { key: '', routes: null };
      if ((evt?.kind === 'RANDOMIZER_UPDATED' || evt?.kind === 'ROOM_UPDATED') && (this.romLoaded || this.ndsRomLoaded)) {
        this.reapplyRandomizerToLoadedRom();
      }
    }

    if (evt?.kind === 'RUN_RECORDS_RESET') {
      this.currentRouteId = null;
      this.cachedBadges = 0;
      this.lastPartySignature = '';
      this.localPose = null;
      this.lastPoseSignature = '';
      this._lastRawPartySig = '';
      this._lastStoryProgressSig = '';
      if (evt.clearGroup) {
        this.monitor.resetTracking();
        this.gen5Monitor.resetTracking();
      }
      if (evt.playerId && evt.playerId !== this.playerId) {
        this.showToast(`${evt.playerName || 'Parceiro'} apagou o save e limpou os registros da sala.`, 'info');
      }
    }

    if (evt?.type === 'VIOLATION_ALERT') {
      this.showToast(`Alerta · ${evt.player}: ${evt.detail}`, 'danger');
    } else if (evt?.type === 'BATTLE_DEFEAT_ALERT' && evt.playerId !== this.playerId) {
      this.showToast(
        `${evt.playerName} perdeu a batalha!${evt.resetSave ? ' Save resetado automaticamente.' : ''}`,
        'danger'
      );
    }

    this.syncStoryCoopMode();
    if (this.isGbaDualStoryCoop() && this.romLoaded && this.bridge?.mode === 'WASM' && this.bridge.isReady()) {
      this._syncLocalRawPartyToServer();
      this._syncLocalStoryProgressToServer();
    }
    this.renderRouteMonitor();
    this.renderRightPanel();
  }

  openConfirmModal({ title, message, confirmLabel = 'Confirmar', onConfirm }) {
    const modal = document.getElementById('confirm-modal');
    if (!modal) return;
    const titleEl = document.getElementById('confirm-modal-title');
    const msgEl = document.getElementById('confirm-modal-message');
    const acceptEl = document.getElementById('confirm-accept-btn');
    if (titleEl) titleEl.textContent = title || 'Confirmar ação?';
    if (msgEl) msgEl.textContent = message || '';
    if (acceptEl) acceptEl.textContent = confirmLabel;
    this._confirmCallback = onConfirm || null;
    modal.classList.remove('hidden');
  }

  closeConfirmModal() {
    this._confirmCallback = null;
    document.getElementById('confirm-modal')?.classList.add('hidden');
    this.getActiveBridge()?.canvas?.focus();
  }

  _stopPeerLinkCableLocal({ notifyServer = false, reloadSinglePlayer = true } = {}) {
    if (this._linkStartTimer) {
      clearTimeout(this._linkStartTimer);
      this._linkStartTimer = null;
    }
    this._linkPendingSessionId = '';

    const wasActive = Boolean(this.bridge.linkCableActive);
    this.linkSync.reset({ releaseHeld: wasActive });

    if (wasActive) {
      this.bridge.onInputOverride = null;
      this.bridge.stopLinkCableSession({ reloadSinglePlayer });
      this.monitor.resetTracking();
    }

    if (notifyServer && this.socket?.connected) {
      this.socket.send({ type: 'LINK_CABLE_STOP' });
    }

    this.syncStoryCoopMode();
    this.renderRightPanel();
  }

  _sendLinkCableReady({ silent = false } = {}) {
    if (!this.romLoaded || !this.bridge.isReady()) {
      if (!silent) this.showToast('Carregue sua ROM 32-bit compatível primeiro.', 'warning');
      return;
    }
    if (!this.socket?.connected || !this.room) {
      if (!silent) this.showToast('Entre em uma sala conectada para usar o Cabo Link.', 'warning');
      return;
    }

    const saveBytes = this.bridge.readLocalSaveBytes();
    const saveBase64 = uint8ToBase64(saveBytes);
    const payload = {
      type: 'LINK_CABLE_READY',
      ready: true,
      romHash: this.bridge.romHash || '',
      romTitle: this.romCatalog?.header?.gameName || this.bridge.romName || '',
      saveBase64
    };
    if (this._selectedLinkPartnerId) {
      payload.targetPartnerId = this._selectedLinkPartnerId;
    }
    this.socket.send(payload);
    if (!silent) {
      this.showToast('Pronto no Cabo Link! Aguardando seu parceiro conectar...', 'info');
    }
  }

  toggleLinkCableSession({ skipConfirm = false } = {}) {
    if (this.isNdsMode()) return;
    if (this.bridge.linkCableActive || this._linkStartTimer) {
      this._stopPeerLinkCableLocal({ notifyServer: true, reloadSinglePlayer: true });
      this.showToast('Cabo Link desconectado. Seu jogo continua salvo localmente.', 'info');
      return;
    }

    const lc = this.getRoomLinkCable();
    const iAmReady = Array.isArray(lc?.readyPlayerIds) && lc.readyPlayerIds.includes(this.playerId);
    if (iAmReady) {
      if (this.socket?.connected) {
        this.socket.send({ type: 'LINK_CABLE_READY', ready: false });
      }
      this.showToast('Conexão do Cabo Link cancelada.', 'info');
      return;
    }

    if (!this.romLoaded || !this.bridge.isReady()) {
      this.showToast('Carregue sua ROM 32-bit compatível primeiro.', 'warning');
      return;
    }
    if (!this.bridge.isLinkCableSupported()) {
      this.showToast('Cabo Link indisponível nesta sessão do navegador.', 'warning');
      return;
    }
    if (!this.socket?.connected || !this.room) {
      this.showToast('Entre em uma sala conectada para usar o Cabo Link.', 'warning');
      return;
    }
    if (lc?.active) {
      this.showToast('O Cabo Link já está conectado entre 2 jogadores nesta sala.', 'warning');
      return;
    }

    if (skipConfirm) {
      this._sendLinkCableReady();
      return;
    }

    const existingSave = this.bridge.readLocalSaveBytes();
    const hasSave = Boolean(existingSave && existingSave.length > 0);
    this.openConfirmModal({
      title: 'Conectar Cabo Link?',
      message: hasSave
        ? 'Para ligar o Cabo Link, o emulador reinicia carregando o seu último save salvo dentro do jogo (Start → Save). Já salvou seu progresso?'
        : 'Nenhum save salvo foi encontrado ainda. Para não perder seu progresso atual, salve dentro do jogo (Start → Save) antes de conectar. Deseja conectar agora mesmo assim?',
      confirmLabel: hasSave ? 'Já salvei, conectar' : 'Conectar mesmo assim',
      onConfirm: () => this._sendLinkCableReady()
    });
  }

  handleLinkSessionStart(msg) {
    if (this.isNdsMode() || !msg?.sessionId) return;
    if (!this.romLoaded || !this.bridge.isReady()) {
      this.socket?.send({ type: 'LINK_CABLE_STOP' });
      this.showToast('Carregue sua ROM antes de iniciar o Cabo Link.', 'warning');
      return;
    }

    if (this._linkStartTimer) {
      clearTimeout(this._linkStartTimer);
      this._linkStartTimer = null;
    }
    this.linkSync.reset({ releaseHeld: false });

    const slot = msg.yourSlot === 2 ? 2 : 1;
    const p1SaveBytes = msg.p1SaveBase64 ? base64ToUint8(msg.p1SaveBase64) : null;
    const p2SaveBytes = msg.p2SaveBase64 ? base64ToUint8(msg.p2SaveBase64) : null;
    const delayMs = Math.max(0, Math.min(2000, Number(msg.startDelayMs) || 0));
    const inputDelayFrames = Number.isFinite(Number(msg.inputDelayFrames)) ? Number(msg.inputDelayFrames) : 8;
    const sessionId = msg.sessionId;
    this._linkPendingSessionId = sessionId;

    this.renderRightPanel();

    this._linkStartTimer = setTimeout(() => {
      this._linkStartTimer = null;
      if (this._linkPendingSessionId !== sessionId || !this.romLoaded || !this.bridge.isReady()) return;

      const res = this.bridge.startLinkCableSession({
        localSlot: slot,
        p1SaveBytes,
        p2SaveBytes,
        onVideoFrameEnded: () => this.linkSync.onCoreVideoFrameEnded({ callbacksPerStep: 2 })
      });

      if (!res?.started) {
        this._linkPendingSessionId = '';
        this.socket?.send({ type: 'LINK_CABLE_STOP' });
        this.showToast('Não foi possível conectar o Cabo Link nesta ROM.', 'danger');
        this.renderRightPanel();
        return;
      }

      this.linkSync.start(sessionId, { localSlot: slot, inputDelayFrames });
      this.bridge.onInputOverride = (btn, state) => this.linkSync.handleLocalInput(btn, state);
      this.monitor.resetTracking();
      this.monitor._lastPoseCoords = null;
      this.localPose = null;
      this.currentRouteId = null;
      this.lastPoseSignature = '';
      this.lastPoseSentAt = 0;
      this.lastLinkPosePollAt = 0;
      this.lastLinkRamPollAt = 0;
      this.updateCoopHudStatus();
      this.renderRightPanel();
      this.showToast(
        `Cabo Link conectado! Você é o Jogador ${slot}. No jogo, abra Start → Co-op.`,
        'info'
      );
    }, delayMs);
  }

  handleLinkRemoteInput(msg) {
    this.linkSync.handleRemoteInput(msg);
  }

  handleLinkRemoteFrameSync(msg) {
    this.linkSync.handleRemoteFrameSync(msg);
  }

  handleLinkSessionEnded(msg) {
    const wasActiveOrPending = Boolean(this.bridge.linkCableActive || this._linkStartTimer || this._linkPendingSessionId);
    this._stopPeerLinkCableLocal({ notifyServer: false, reloadSinglePlayer: true });
    if (wasActiveOrPending) {
      const reasonText =
        msg?.reason === 'partner_disconnected'
          ? 'Cabo Link encerrado porque seu parceiro desconectou.'
          : `${msg?.byPlayerName || 'Seu parceiro'} desconectou o Cabo Link.`;
      this.showToast(`${reasonText} Seu progresso continua salvo no seu jogo.`, 'info');
    }
  }

  _downloadBytesAsSave(bytes, baseTitle = 'quetzal') {
    if (!bytes || !bytes.length) return false;
    const safeName = String(baseTitle || 'quetzal')
      .replace(/\.(gba|gbc|gb|sav)$/i, '')
      .replace(/[^a-zA-Z0-9._-]/g, '_');
    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}.sav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }

  async _persistHostLink4Save(bytes) {
    if (!bytes || !bytes.length) return;
    this._lastHostLink4SaveBytes = new Uint8Array(bytes);
    try {
      if (this.bridge?.module?.FS) {
        this.bridge.module.FS.writeFile('/data/saves/active_rom.sav', bytes);
        if (typeof this.bridge.module.FSSync === 'function') {
          await Promise.resolve(this.bridge.module.FSSync());
        }
      }
    } catch {}
  }

  toggleLink4Ready() {
    if (this.isNdsMode() || !this.socket?.connected || !this.room) return;
    const l4 = this.getRoomLink4() || {};
    const readyIds = Array.isArray(l4.readyPlayerIds) ? l4.readyPlayerIds : [];
    const iAmReady = readyIds.includes(this.playerId);

    if (iAmReady) {
      this.socket.send({ type: 'LINK4_READY', ready: false });
      this.showToast('Espera do Cabo Link cancelada.', 'info');
      return;
    }

    // Reutiliza automaticamente save local ou save sincronizado anteriormente nesta sala
    let saveBase64 = '';
    if (this.romLoaded && this.bridge.isReady()) {
      const localSave = this.bridge.readLocalSaveBytes();
      if (localSave && localSave.length > 0) {
        saveBase64 = uint8ToBase64(localSave);
      }
    }
    if (!saveBase64) {
      const stored = loadGuestSaveFromStorage(this.room.id, l4.romTitle || '');
      if (stored?.saveBase64) {
        saveBase64 = stored.saveBase64;
      }
    }

    this.socket.send({
      type: 'LINK4_READY',
      ready: true,
      romTitle: this.romCatalog?.header?.gameName || this.bridge.romName || '',
      saveBase64
    });
    this.showToast(
      saveBase64
        ? 'Pronto no Cabo Link! Seu save anterior será carregado automaticamente.'
        : 'Pronto no Cabo Link! Aguardando o Host iniciar a sessão.',
      'info'
    );
  }

  startLink4AsHost({ includeAllConnected = true } = {}) {
    if (this.isNdsMode()) return;
    if (!this.socket?.connected || !this.room) {
      this.showToast('Entre em uma sala conectada para iniciar o Cabo Link.', 'warning');
      return;
    }
    if (!this.getMe()?.isHost) {
      this.showToast('Apenas o Host pode iniciar o Cabo Link 2–4P.', 'warning');
      return;
    }
    if (!this.romLoaded || !this.bridge._lastRomBytes) {
      this.showToast('Carregue sua ROM 32-bit (.gba) primeiro.', 'warning');
      return;
    }

    const hostSaveBytes = this.bridge.readLocalSaveBytes();
    const saveBase64 = hostSaveBytes ? uint8ToBase64(hostSaveBytes) : '';
    const romTitle = this.romCatalog?.header?.gameName || this.bridge.romName || 'ROM Link 4P';

    this.socket.send({
      type: 'LINK4_START',
      romTitle,
      saveBase64,
      includeAllConnected
    });
    this.showToast('Iniciando emulador 4-Core e conectando jogadores...', 'info');
  }

  async stopLink4Local({ notifyServer = false, reloadSinglePlayer = true } = {}) {
    const wasHost = Boolean(this.link4Host?.active);
    const wasGuest = Boolean(this.link4Guest?.active);

    if (wasHost) {
      const finalHostSave = this.link4Host.exportSlotSave(0);
      this.link4Host.stop({ exportFinalSaves: true });
      if (finalHostSave && finalHostSave.length > 0) {
        await this._persistHostLink4Save(finalHostSave);
      }
    }
    if (wasGuest) {
      this.link4Guest.stop({ releaseKeys: notifyServer });
    }

    if (wasHost || wasGuest) {
      this.bridge.onInputOverride = null;
      this.bridge.externalMemoryReader = null;
      this.bridge._activePressedButtons?.clear();
      this.touchGamepad?.releaseAll();
    }

    if (notifyServer && this.socket?.connected) {
      this.socket.send({ type: 'LINK4_STOP' });
    }

    if (wasHost && reloadSinglePlayer && this.romLoaded && this.bridge._lastRomFile) {
      try {
        await this.bridge.loadRomFile(this.bridge._lastRomFile, this.bridge._lastRomBytes);
        if (this._lastHostLink4SaveBytes && this.bridge.module?.FS) {
          this.bridge.module.FS.writeFile('/data/saves/active_rom.sav', this._lastHostLink4SaveBytes);
          if (typeof this.bridge.module.FSSync === 'function') {
            await Promise.resolve(this.bridge.module.FSSync());
          }
          if (typeof this.bridge.module.quickReload === 'function') {
            this.bridge.module.quickReload();
          }
        }
      } catch {}
    }

    this.syncStoryCoopMode();
    this.updateCoopHudStatus();
    this.renderRightPanel();
  }

  async handleLink4HostStart(msg) {
    if (this.isNdsMode() || !msg?.sessionId) return;
    if (!this.romLoaded || !this.bridge._lastRomBytes) {
      this.socket?.send({ type: 'LINK4_STOP' });
      this.showToast('Carregue sua ROM (.gba) antes de iniciar o Cabo Link.', 'warning');
      return;
    }

    // Encerra qualquer sessão antiga de 2P ou 4P antes de iniciar
    if (this.bridge.linkCableActive) {
      this._stopPeerLinkCableLocal({ notifyServer: false, reloadSinglePlayer: false });
    }

    // Salva progresso atual e pausa loop do emulador single-player
    const curSave = this.bridge.readLocalSaveBytes();
    if (curSave && curSave.length > 0) {
      await this._persistHostLink4Save(curSave);
    }
    this.bridge.stopMainLoopSafely();

    const freshCanvas = this.bridge.getCleanCanvas();
    this.canvas = freshCanvas;
    document.getElementById('rom-overlay')?.classList.add('hidden');

    try {
      await this.link4Host.start({
        sessionId: msg.sessionId,
        romTitle: msg.romTitle || this.bridge.romName || 'ROM Link 4P',
        romBytes: this.bridge._lastRomBytes,
        slots: msg.slots || [],
        canvas: freshCanvas,
        volume: this.bridge.volume,
        muted: this.bridge.muted,
        onSendWs: (payload) => {
          if (this.socket?.connected) this.socket.send(payload);
        },
        onHostSave: (bytes) => {
          this._persistHostLink4Save(bytes);
        },
        onGuestStatusChange: () => {
          this.updateCoopHudStatus();
          this.renderRightPanel();
        }
      });

      this.bridge.onInputOverride = (btn, state) => this.link4Host.handleLocalButton(btn, state);
      this.bridge.externalMemoryReader = (addr, len) => this.link4Host.readMemoryBytes(addr, len);
      this.syncStoryCoopMode();
      this.updateCoopHudStatus();
      this.renderRightPanel();
      freshCanvas?.focus();

      this.showToast(
        `Cabo Link 4P ativo (${msg.playerCount} jogadores)! No jogo, abra Start → Co-op.`,
        'info'
      );
    } catch (err) {
      this.link4Host.stop({ exportFinalSaves: false });
      this.socket?.send({ type: 'LINK4_STOP' });
      this.showToast(`Falha ao iniciar Cabo Link 4P: ${err?.message || 'erro desconhecido'}`, 'danger');
      await this.stopLink4Local({ notifyServer: false, reloadSinglePlayer: true });
    }
  }

  handleLink4GuestJoined(msg) {
    if (this.isNdsMode() || !msg?.sessionId) return;

    if (this.bridge.linkCableActive) {
      this._stopPeerLinkCableLocal({ notifyServer: false, reloadSinglePlayer: false });
    }
    if (this.romLoaded) {
      this.bridge.stopMainLoopSafely();
    }

    const freshCanvas = this.bridge.getCleanCanvas();
    this.canvas = freshCanvas;
    document.getElementById('rom-overlay')?.classList.add('hidden');

    this.link4Guest.start({
      sessionId: msg.sessionId,
      roomId: this.room?.id || '',
      romTitle: msg.romTitle || 'ROM Link 4P',
      yourSlot: msg.yourSlot || 2,
      hostPlayerId: msg.hostPlayerId || '',
      canvas: freshCanvas,
      volume: this.bridge.volume,
      muted: this.bridge.muted,
      onSendWs: (payload) => {
        if (this.socket?.connected) this.socket.send(payload);
      },
      onTransportChange: () => {
        this.updateCoopHudStatus();
        this.renderRightPanel();
      },
      onSaveReceived: () => {
        this._link4GuestSavedBytes = true;
        this.renderRightPanel();
      }
    });

    this.bridge.onInputOverride = (btn, state) => this.link4Guest.handleLocalButton(btn, state);
    this.syncStoryCoopMode();
    this.updateCoopHudStatus();
    this.renderRightPanel();
    freshCanvas?.focus();

    this.showToast(
      `Conectado ao Cabo Link como Jogador ${msg.yourSlot} (Host: ${msg.hostName || 'Host'})!`,
      'info'
    );
  }

  handleLink4RtcOffer(msg) {
    this.link4Guest?.handleRtcOffer(msg?.fromPlayerId, msg?.sdp);
  }

  handleLink4RtcAnswer(msg) {
    this.link4Host?.handleRtcAnswer(msg?.fromPlayerId, msg?.sdp);
  }

  handleLink4RtcIce(msg) {
    if (this.link4Host?.active) {
      this.link4Host.handleRtcIce(msg?.fromPlayerId, msg?.candidate);
    } else if (this.link4Guest?.active) {
      this.link4Guest.handleRtcIce(msg?.fromPlayerId, msg?.candidate);
    }
  }

  handleLink4RemoteInput(msg) {
    if (this.link4Host?.active) {
      this.link4Host.handleRemoteInput(msg?.fromPlayerId, msg?.keymask, msg?.seq);
    }
  }

  handleLink4Frame(msg) {
    if (this.link4Guest?.active && msg?.frame) {
      this.link4Guest.handleFallbackFrame(msg.frame);
    }
  }

  handleLink4SaveReceived(msg) {
    if (msg?.saveBase64) {
      this.link4Guest?.handleSaveReceived(msg.saveBase64);
    }
  }

  handleLink4GuestLeft(msg) {
    if (!this.link4Host?.active) return;
    this.link4Host.detachGuest(msg?.playerId);
    this.updateCoopHudStatus();
    this.renderRightPanel();
    this.showToast(
      `${msg?.playerName || 'Jogador'} (P${msg?.slot || '?'}) saiu. Os demais jogadores continuam conectados.`,
      'info'
    );
  }

  async handleLink4SessionEnded(msg) {
    const wasActive = this.isLink4Active();
    await this.stopLink4Local({ notifyServer: false, reloadSinglePlayer: true });
    if (wasActive) {
      const reasonText =
        msg?.reason === 'no_guests_left'
          ? 'Todos os convidados saíram do Cabo Link.'
          : msg?.reason === 'partner_disconnected'
            ? `Sessão encerrada porque ${msg?.byPlayerName || 'o Host'} desconectou.`
            : `${msg?.byPlayerName || 'O Host'} encerrou a sessão Cabo Link.`;
      this.showToast(`${reasonText} Os saves foram sincronizados.`, 'info');
    }
  }

  async reapplyRandomizerToLoadedRom() {
    if (this._reapplyingRandomizer) return;
    this._reapplyingRandomizer = true;
    try {
      const randCfg = normalizeRandomizerConfig(this.room?.randomizer);
      const sourceCaption = document.getElementById('rom-source-caption');

      if (this.isNdsMode()) {
        if (!this.ndsRomLoaded || !this.ndsBridge._lastRomFile) return;
        const shouldRandomize = Boolean(randCfg.enabled && (randCfg.wildEncounters || randCfg.trainers));
        let randResult = null;
        await this.ndsBridge.reloadWithCurrentRom({
          onRomBufferReady: shouldRandomize
            ? (romView) => {
                randResult = randomizeNdsRom(romView, randCfg, { inPlace: true });
                if (randResult) randResult.romBytes = null;
              }
            : undefined
        });
        this._gen5RandRoutesCache = { key: '', routes: null };
        this.gen5Monitor.resetTracking();
        if (randResult?.applied) {
          if (sourceCaption) {
            sourceCaption.textContent = `Randomizer · ${randResult.seed}`;
            sourceCaption.classList.remove('hidden');
          }
          this.showToast(`Randomizer reaplicado automaticamente (Seed ${randResult.seed}).`, 'info');
        } else if (!randCfg.enabled) {
          if (sourceCaption) {
            sourceCaption.textContent = '';
            sourceCaption.classList.add('hidden');
          }
          this.showToast('Randomizer desativado — ROM original restaurada mantendo seu save.', 'info');
        }
        this.renderRouteMonitor();
        return;
      }

      if (!this.romLoaded || !this.bridge._lastRomFile) return;
      const cleanBytes = this.bridge.getCleanRomBytes();
      if (!cleanBytes) return;
      if (isQuetzalRom(cleanBytes, this.bridge.romName || '')) {
        this.showToast('Esta ROM utiliza seu próprio Randomizer interno.', 'info');
        return;
      }

      if (typeof this.bridge.module?.FSSync === 'function') {
        try { await this.bridge.module.FSSync(); } catch {}
      }

      const wantsRand = Boolean(randCfg.enabled && (randCfg.wildEncounters || randCfg.trainers || randCfg.starters));
      let overrideBytes = cleanBytes;
      let randResult = null;
      if (wantsRand) {
        const workBytes = new Uint8Array(cleanBytes);
        randResult = randomizeGbaRom(workBytes, randCfg);
        if (randResult?.applied) {
          overrideBytes = randResult.romBytes;
        }
      }

      const info = await this.bridge.loadRomFile(this.bridge._lastRomFile, overrideBytes, {
        cleanBaseBytes: cleanBytes
      });
      let isSlNetRom = Boolean(this.bridge.isFireRedSlNet);
      if (info.romBytes && info.romBytes.length >= 192) {
        try {
          if (this.romCatalog) this.romCatalog.dispose();
          this.romCatalog = new Gen3RomCatalog(info.romBytes, info.romName || '');
          if (randResult?.starterIds?.length === 3) {
            this.romCatalog.setStarterOverrides(randResult.starterIds);
          }
          this.monitor.setRomCatalog(this.romCatalog);
          const summary = this.romCatalog.getSummary();
          this._applyRomCatalogToWorldData(this.romCatalog, summary.gameName || info.romName || 'ROM Local');
          isSlNetRom = Boolean(summary.isFireRedSlNet || this.bridge.isFireRedSlNet);
          const effectiveVersion = isSlNetRom ? 'firered_slnet' : summary.gameVersion;
          this.bridge.preferredGameVersion = effectiveVersion;
          this.monitor.setGameVersion(effectiveVersion);
          this.monitor.appliedInitialSetDefault = false;
        } catch {}
      } else if (isSlNetRom) {
        this.bridge.preferredGameVersion = 'firered_slnet';
        this.monitor.setGameVersion('firered_slnet');
      }
      this.monitor.resetTracking();
      if (randResult?.applied) {
        if (sourceCaption) {
          sourceCaption.textContent = isSlNetRom
            ? `Co-op SLNET · Randomizer ${randResult.seed}`
            : `Randomizer · ${randResult.seed}`;
          sourceCaption.classList.remove('hidden');
        }
        this.showToast(`Randomizer reaplicado automaticamente (Seed ${randResult.seed}).`, 'info');
      } else if (!randCfg.enabled) {
        if (sourceCaption) {
          if (isSlNetRom) {
            sourceCaption.textContent = 'Co-op · SLNET';
            sourceCaption.classList.remove('hidden');
          } else {
            sourceCaption.textContent = '';
            sourceCaption.classList.add('hidden');
          }
        }
        this.showToast(
          isSlNetRom
            ? 'Randomizer desativado — ROM Co-op SLNET restaurada mantendo seu save.'
            : 'Randomizer desativado — ROM original restaurada mantendo seu save.',
          'info'
        );
      } else if (randResult && !randResult.applied) {
        this.showToast(`Não foi possível aplicar o Randomizer nesta ROM (${randResult.reason || 'incompatível'}).`, 'warning');
      }
      this.renderRouteMonitor();
    } catch (err) {
      this.showToast(err?.message || 'Não foi possível reaplicar o Randomizer.', 'danger');
    } finally {
      this._reapplyingRandomizer = false;
    }
  }

  _resetLocalRunState() {
    this.currentRouteId = null;
    this.cachedBadges = 0;
    this.lastPartySignature = '';
    this.localPose = null;
    this.lastPoseSignature = '';
    this._lastRawPartySig = '';
    this._lastStoryProgressSig = '';
    this._pendingAutoReleases = [];
    this.monitor.resetTracking();
    this.gen5Monitor.resetTracking();
    if (this.room && this.socket?.connected) {
      this.socket.send({
        type: 'RESET_RUN_RECORDS',
        clearGroup: true,
        reason: 'save_erased'
      });
    }
    this.renderRouteMonitor();
    this.renderRightPanel();
  }

  async eraseCurrentRomSave({ reason = 'manual' } = {}) {
    try {
      if (this.isNdsMode()) {
        const randCfg = normalizeRandomizerConfig(this.room?.randomizer);
        const shouldRandomize = Boolean(randCfg.enabled && (randCfg.wildEncounters || randCfg.trainers));
        const res = await this.ndsBridge.eraseSaveData({
          reloadRom: Boolean(this.ndsBridge._lastRomFile),
          loadOptions: shouldRandomize
            ? {
                onRomBufferReady: (romView) => {
                  randomizeNdsRom(romView, randCfg, { inPlace: true });
                }
              }
            : {}
        });
        this._resetLocalRunState();
        const msg =
          reason === 'defeat'
            ? 'Derrota em batalha! Save apagado e jogo reiniciado automaticamente.'
            : res.reloaded
              ? 'Save da ROM apagado, registros da sala limpos e jogo reiniciado do zero.'
              : 'Dados de save e registros da sala apagados.';
        this.showToast(msg, reason === 'defeat' ? 'danger' : 'info');
        return true;
      }

      if (this.bridge.linkCableActive || this._linkStartTimer) {
        this._stopPeerLinkCableLocal({ notifyServer: true, reloadSinglePlayer: false });
      }
      this._cleanupGbaCoopBattleLocal({ restoreParty: false, notify: true });

      let nextRomBytes = null;
      if (this.bridge._lastRomFile) {
        const randCfg = normalizeRandomizerConfig(this.room?.randomizer);
        const wantsRand = Boolean(randCfg.enabled && (randCfg.wildEncounters || randCfg.trainers || randCfg.starters));
        const cleanBytes = this.bridge.getCleanRomBytes();
        const baseBytes = cleanBytes
          ? new Uint8Array(cleanBytes)
          : new Uint8Array(await this.bridge._lastRomFile.arrayBuffer());
        if (wantsRand && !isQuetzalRom(baseBytes, this.bridge.romName || '')) {
          const randRes = randomizeGbaRom(baseBytes, randCfg);
          if (randRes.applied) {
            nextRomBytes = randRes.romBytes;
          }
        } else {
          nextRomBytes = baseBytes;
        }
      }

      const res = await this.bridge.eraseSaveData({
        reloadRom: Boolean(this.bridge._lastRomFile),
        romBytesOverride: nextRomBytes
      });
      if (this.bridge.isFireRedSlNet) {
        this.bridge.preferredGameVersion = 'firered_slnet';
        this.monitor.setGameVersion('firered_slnet');
      }
      this._resetLocalRunState();
      const msg =
        reason === 'defeat'
          ? 'Derrota em batalha! Save apagado e jogo reiniciado automaticamente.'
          : res.reloaded
            ? 'Save da ROM apagado, registros da sala limpos e jogo reiniciado do zero.'
            : 'Dados de save e registros da sala apagados.';
      this.showToast(msg, reason === 'defeat' ? 'danger' : 'info');
      return true;
    } catch (err) {
      this.showToast(err?.message || 'Não foi possível apagar o save da ROM.', 'danger');
      return false;
    }
  }

  async handleAutomaticBattleDefeatReset() {
    if (this._isResettingSaveOnDefeat) return;
    this._isResettingSaveOnDefeat = true;
    try {
      await this.eraseCurrentRomSave({ reason: 'defeat' });
    } finally {
      setTimeout(() => {
        this._isResettingSaveOnDefeat = false;
      }, 2500);
    }
  }

  handleEnforceNickname(cmd) {
    this.monitor.injectSyncedNickname(cmd.routeId, cmd.pid, cmd.nickname);
    this.showToast(`Apelido sincronizado com o Soul Link: "${cmd.nickname}".`, 'info');
  }

  _isGbaCombatActiveForAutoRelease() {
    if (this.isNdsMode()) return false;
    if (
      this._coopBattleActiveAsLeader ||
      this._coopBattleActiveAsPartner ||
      this._slNetPendingLeaderStart ||
      this.slNetBridge?.isInCoopBattle() ||
      this.localPose?.inBattle
    ) {
      return true;
    }
    if (this.romLoaded && this.bridge?.isReady() && this.monitor?.isInActiveBattle()) {
      return true;
    }
    return false;
  }

  _queueAutoRelease(cmd) {
    if (!cmd) return;
    if (!Array.isArray(this._pendingAutoReleases)) {
      this._pendingAutoReleases = [];
    }
    const key = `${cmd.routeId}:${cmd.pid ?? ''}:${cmd.originPlayerId ?? ''}`;
    if (this._pendingAutoReleases.some((item) => `${item.routeId}:${item.pid ?? ''}:${item.originPlayerId ?? ''}` === key)) {
      return;
    }
    this._pendingAutoReleases.push({ ...cmd });
  }

  _executeAutoReleaseCommand(cmd) {
    if (!cmd) return false;
    if (!this.isNdsMode() && this.bridge.isReady()) {
      const me = this.getMe();
      const targetPid = cmd.originPlayerId && me?.id === cmd.originPlayerId ? cmd.pid : null;
      const result = this.monitor.releasePokemon(cmd.routeId, targetPid);
      if (result.released) {
        const where = result.location === 'PC' ? 'Box' : 'Equipe';
        this.showToast(
          `Release automático (${cmd.routeName}): ${result.pokemon.nickname || result.pokemon.speciesName} foi liberado (${where}).`,
          'danger'
        );
        return true;
      }
      if (result.reason === 'IN_BATTLE') {
        this._queueAutoRelease(cmd);
        return false;
      }
      if (result.reason === 'LAST_PARTY_MON') {
        this.showToast(
          `Release automático (${cmd.routeName}): ${result.pokemon.nickname || result.pokemon.speciesName} é o único membro da equipe. Capture ou retire outro para liberá-lo manualmente.`,
          'danger'
        );
        return true;
      }
    }

    this.showToast(
      `Release automático (${cmd.routeName}): ${cmd.victimName} de ${cmd.causedBy} foi nocauteado. Vínculo liberado automaticamente para você e a dupla.`,
      'danger'
    );
    return true;
  }

  _flushPendingAutoReleases() {
    if (!Array.isArray(this._pendingAutoReleases) || this._pendingAutoReleases.length === 0) return;
    if (this.isNdsMode() || !this.bridge?.isReady() || this._isGbaCombatActiveForAutoRelease()) return;

    const queued = this._pendingAutoReleases.splice(0, this._pendingAutoReleases.length);
    for (const cmd of queued) {
      this._executeAutoReleaseCommand(cmd);
    }
  }

  handleMandatoryRelease(cmd) {
    if (cmd.autoRelease) {
      if (!this.isNdsMode() && (this._isGbaCombatActiveForAutoRelease() || !this.bridge.isReady())) {
        this._queueAutoRelease(cmd);
        this.showToast(
          `Release automático agendado (${cmd.routeName}): ${cmd.victimName} será liberado ao fim do combate.`,
          'danger'
        );
        return;
      }

      this._executeAutoReleaseCommand(cmd);
      return;
    }

    this.showToast(
      `Morte no Soul Link (${cmd.routeName}): ${cmd.victimName} de ${cmd.causedBy} foi nocauteado. Faça o Release do membro vinculado.`,
      'danger'
    );
  }

  getRouteEncounterData(route) {
    if (!this.isNdsMode() && this.romCatalog) {
      return this.romCatalog.getRouteEncounters(route.id);
    }

    const starters =
      Array.isArray(route.starters) && route.starters.length > 0
        ? route.starters.map((id) => ({
            speciesId: id,
            name: this.getActiveSpeciesName(id),
            minLevel: 5,
            maxLevel: 5,
            chance: null
          }))
        : [];

    if (route.encounters && route.encounters.length > 0) {
      const equalPct = Math.round(100 / route.encounters.length);
      return {
        source: route.category === 'Inicial' ? 'STARTER' : 'FALLBACK',
        methods: {
          land: route.encounters.map((id) => ({
            speciesId: id,
            name: this.getActiveSpeciesName(id),
            minLevel: route.category === 'Inicial' ? 5 : null,
            maxLevel: route.category === 'Inicial' ? 5 : null,
            chance: route.category === 'Inicial' ? null : equalPct
          })),
          water: [],
          rockSmash: [],
          fishingOld: [],
          fishingGood: [],
          fishingSuper: []
        },
        starters
      };
    }

    return {
      source: 'NONE',
      methods: { land: [], water: [], rockSmash: [], fishingOld: [], fishingGood: [], fishingSuper: [] },
      starters
    };
  }

  renderEncounterRow(entry) {
    const spName = escapeHtml(entry.name || this.getActiveSpeciesName(entry.speciesId));
    const spriteImg = this.renderSpriteImg(entry.speciesId, entry.name, 'encounter-sprite', spName);
    let levelText = '';
    if (entry.minLevel && entry.maxLevel) {
      levelText = entry.minLevel === entry.maxLevel ? `Lv.${entry.minLevel}` : `Lv.${entry.minLevel}–${entry.maxLevel}`;
    }
    const chanceVal = typeof entry.chance === 'number' ? entry.chance : null;
    const barScale = chanceVal !== null ? Math.max(0.06, Math.min(1, chanceVal / 100)) : 1;

    return `
      <div class="encounter-row">
        ${spriteImg}
        <div class="encounter-main">
          <div class="encounter-name-line">
            <span class="encounter-species">${spName}</span>
            ${levelText ? `<span class="encounter-level">${levelText}</span>` : ''}
          </div>
          ${
            chanceVal !== null
              ? `<div class="encounter-bar-track"><div class="encounter-bar-fill" style="transform:scaleX(${barScale.toFixed(2)})"></div></div>`
              : ''
          }
        </div>
        <span class="encounter-chance">${chanceVal !== null ? `${chanceVal}%` : 'Inicial'}</span>
      </div>
    `;
  }

  renderRouteEncountersSection(route, record = null, me = null) {
    const data = this.getRouteEncounterData(route);
    const { methods, source } = data;
    if (this.romCatalog?.header?.isQuetzal && source !== 'ROM') {
      return `
        <div class="rom-encounters-section">
          <div class="encounters-header-row">
            <span class="encounters-title">ROM 32-bit Expandida</span>
            <span class="encounters-origin">RAM ao vivo</span>
          </div>
          <div class="encounters-spoiler-note">Compatível com tabelas expandidas e randomizer interno do save: sua equipe é registrada automaticamente na área ao entrar no grupo.</div>
        </div>
      `;
    }
    const starters = Array.isArray(data.starters) ? data.starters : [];
    const hasFishing =
      methods.fishingOld.length > 0 || methods.fishingGood.length > 0 || methods.fishingSuper.length > 0;

    const availableTabs = [];
    if (methods.land.length > 0) availableTabs.push({ key: 'land', label: source === 'STARTER' ? 'Iniciais' : 'Grama' });
    if (methods.water.length > 0) availableTabs.push({ key: 'water', label: 'Água' });
    if (hasFishing) availableTabs.push({ key: 'fishing', label: 'Pesca' });
    if (methods.rockSmash.length > 0) availableTabs.push({ key: 'rockSmash', label: 'Rock Smash' });

    if (availableTabs.length === 0 && starters.length === 0) return '';

    const hideStarters = this.shouldHideStarterSpoilers(route, record, me);
    const hideWild = source === 'STARTER' ? hideStarters : this.shouldHideRouteSpoilers(route, record, me);

    const startersHtml =
      starters.length > 0
        ? hideStarters
          ? `
      <div class="rom-encounters-section">
        <div class="encounters-header-row">
          <span class="encounters-title">Iniciais</span>
          <span class="encounters-origin">Randomizer</span>
        </div>
        <div class="encounters-spoiler-note">Oculto até você escolher o inicial nesta rota.</div>
      </div>
    `
          : `
      <div class="rom-encounters-section">
        <div class="encounters-header-row">
          <span class="encounters-title">Iniciais</span>
          <span class="encounters-origin">Escolha inicial</span>
        </div>
        <div class="encounter-list">${starters.map((e) => this.renderEncounterRow(e)).join('')}</div>
      </div>
    `
        : '';

    if (availableTabs.length === 0) return startersHtml;

    if (hideWild) {
      const labelTitle = source === 'STARTER' ? 'Iniciais' : 'Espécies da Rota';
      const noteText =
        source === 'STARTER'
          ? 'Oculto até você escolher o inicial nesta rota.'
          : 'Oculto até o encontro desta rota ser concluído.';
      return `
        ${startersHtml}
        <div class="rom-encounters-section">
          <div class="encounters-header-row">
            <span class="encounters-title">${labelTitle}</span>
            <span class="encounters-origin">Randomizer</span>
          </div>
          <div class="encounters-spoiler-note">${noteText}</div>
        </div>
      `;
    }

    const storedTab = this.routeMethodTabs.get(route.id);
    const activeTab = availableTabs.some((t) => t.key === storedTab) ? storedTab : availableTabs[0].key;

    let rowsHtml = '';
    if (activeTab === 'fishing') {
      const rodSections = [
        { label: 'Old Rod', list: methods.fishingOld },
        { label: 'Good Rod', list: methods.fishingGood },
        { label: 'Super Rod', list: methods.fishingSuper }
      ].filter((s) => s.list.length > 0);

      rowsHtml = rodSections
        .map(
          (sec) => `
            <div class="encounter-subhead">${sec.label}</div>
            ${sec.list.map((e) => this.renderEncounterRow(e)).join('')}
          `
        )
        .join('');
    } else {
      rowsHtml = (methods[activeTab] || []).map((e) => this.renderEncounterRow(e)).join('');
    }

    const originText = source === 'ROM' ? '' : source === 'STARTER' ? 'Escolha inicial' : 'Base local';

    const tabsHtml =
      availableTabs.length > 1
        ? `<div class="method-tabs" role="tablist">
            ${availableTabs
              .map(
                (tab) => `
                  <button
                    type="button"
                    class="method-tab-btn ${tab.key === activeTab ? 'active' : ''}"
                    data-route-method="${route.id}:${tab.key}"
                  >${tab.label}</button>
                `
              )
              .join('')}
          </div>`
        : '';

    return `
      ${startersHtml}
      <div class="rom-encounters-section">
        <div class="encounters-header-row">
          <span class="encounters-title">Espécies da Rota</span>
          ${originText ? `<span class="encounters-origin">${originText}</span>` : ''}
        </div>
        ${tabsHtml}
        <div class="encounter-list">${rowsHtml}</div>
      </div>
    `;
  }

  renderDsRouteEncountersStrip(route, record = null, me = null) {
    if (!route?.encounters || route.encounters.length === 0) return '';
    const isStarter = route.category === 'Inicial';
    if (this.shouldHideRouteSpoilers(route, record, me)) {
      const note = isStarter
        ? 'Oculto até você obter o inicial no jogo.'
        : 'Oculto até o encontro desta rota ser concluído.';
      return `
        <div class="ds-encounters-strip ds-encounters-hidden">
          <div class="ds-encounters-label">${isStarter ? 'Iniciais' : 'Espécies da rota'}</div>
          <div class="encounters-spoiler-note">${note}</div>
        </div>
      `;
    }

    const chips = route.encounters
      .map((id) => {
        const name = getGen5SpeciesName(id);
        const spriteImg = this.renderSpriteImg(id, name, 'ds-enc-sprite', '');
        return `
          <span class="ds-enc-chip ds-enc-chip-static">
            ${spriteImg}
            <span>${escapeHtml(name)}</span>
          </span>
        `;
      })
      .join('');

    return `
      <div class="ds-encounters-strip" aria-label="Espécies de ${escapeHtml(route.name)}">
        <div class="ds-encounters-label">${isStarter ? 'Iniciais' : 'Espécies da rota'}</div>
        <div class="ds-encounters-chips">${chips}</div>
      </div>
    `;
  }

  renderRouteMonitor() {
    const container = document.getElementById('routes-list');
    const isNds = this.isNdsMode();
    const hasSession = this._coopGuestStreaming || (isNds ? this.ndsRomLoaded : this.romLoaded);
    if (!this.room || !hasSession) return;

    const isCoop = this.isRoomCoop();
    const me = this.getMe();
    const myTeam = !isCoop ? (me?.team || this.room.formatMeta?.teams?.[0] || 'A') : null;
    const teamRoutes = this.getActiveRouteBag();
    const allRoutes = this.getActiveRoutesList(this.getActiveGameVersion());

    let availableCount = 0;
    let linkedCount = 0;
    let deadCount = 0;

    const hostPlayer = this.isStoryCoopRoom() ? this.room.players?.find((p) => p.isHost) : null;
    const partyOwner = hostPlayer || me;
    const leadMon =
      partyOwner?.party?.[0] ||
      (!isNds
        ? (this.bridge.isReady() ? this.monitor.readParty()?.[0] : null)
        : (this.ndsBridge.isReady() ? this.gen5Monitor.readParty()?.[0] : null));
    let liveRouteId =
      this.currentRouteId !== null && this.currentRouteId !== undefined
        ? this.currentRouteId
        : (this.localPose?.routeId ?? null);
    if ((liveRouteId === null || liveRouteId === undefined) && !isNds && this.romLoaded && this.bridge?.isReady()) {
      const effectivePose = this._readEffectiveLocalPose();
      if (effectivePose) {
        if (!this.localPose) this.localPose = effectivePose;
        if (effectivePose.routeId !== null && effectivePose.routeId !== undefined) {
          liveRouteId = effectivePose.routeId;
        }
      }
      if (liveRouteId === null || liveRouteId === undefined) {
        liveRouteId = this.monitor.readCurrentRouteId();
      }
      if (liveRouteId !== null && liveRouteId !== undefined) {
        this.currentRouteId = liveRouteId;
      }
    }
    const resolvedRouteId =
      liveRouteId !== null && liveRouteId !== undefined
        ? liveRouteId
        : leadMon?.routeId !== undefined
          ? leadMon.routeId
          : (allRoutes[0]?.id ?? 16);
    const currentRouteObj =
      allRoutes.find((r) => r.id === resolvedRouteId) ||
      (liveRouteId !== null && liveRouteId !== undefined
        ? { id: resolvedRouteId, name: this.getRouteNameById(resolvedRouteId), category: 'Cidade', encounters: [] }
        : allRoutes[0]);

    const filtered = allRoutes.filter((route) => {
      const record = teamRoutes[route.id];
      const status = record?.linkStatus || 'AVAILABLE';

      if (status === 'AVAILABLE') availableCount++;
      if (status === 'LINKED' || status === 'PARTIAL') linkedCount++;
      if (status === 'DEAD_PENDING_RELEASE' || status === 'RELEASED' || status === 'FAILED') deadCount++;

      if (this.routeFilter === 'ALL' && this.routeSearch && !route.name.toLowerCase().includes(this.routeSearch)) {
        return false;
      }
      if (this.routeFilter === 'DEAD') {
        return status === 'DEAD_PENDING_RELEASE' || status === 'RELEASED' || status === 'FAILED';
      }
      return true;
    });

    const summaryPrefix = !isCoop && myTeam ? this.t('teamPrefix', { team: myTeam }) : '';
    document.getElementById('route-stats-summary').textContent =
      `${summaryPrefix}${this.t('statsSummary', { open: availableCount, active: linkedCount, dead: deadCount })}`;

    let listToRender;
    if (this.routeFilter === 'CURRENT') {
      listToRender = currentRouteObj ? [currentRouteObj] : [];
    } else {
      listToRender = filtered;
    }

    container.innerHTML = listToRender
      .map((route) => {
        const record = teamRoutes[route.id];
        const status = record?.linkStatus || 'AVAILABLE';
        const statusMeta = {
          AVAILABLE: { label: this.t('statusAvailable'), cls: 'status-open' },
          PARTIAL: { label: this.t('statusPartial'), cls: 'status-partial' },
          LINKED: { label: this.t('statusLinked'), cls: 'status-linked' },
          FAILED: { label: this.t('statusFailed'), cls: 'status-dead' },
          DEAD_PENDING_RELEASE: { label: this.t('statusDeadRelease'), cls: 'status-dead' },
          RELEASED: { label: this.t('statusReleased'), cls: 'status-released' }
        }[status];

        const membersHtml =
          record && record.members && Object.keys(record.members).length > 0
            ? Object.values(record.members)
                .map((m) => {
                  const pokeImg = m.pokemon?.speciesId
                    ? this.renderSpriteImg(m.pokemon.speciesId, m.pokemon.speciesName, 'poke-sprite-mini', '')
                    : '';
                  const pokeLabel = m.pokemon
                    ? `${pokeImg}<span>${escapeHtml(m.pokemon.nickname || m.pokemon.speciesName)} (${escapeHtml(m.pokemon.speciesName)})</span>`
                    : `<span>${escapeHtml(this.t('failedLabel'))}</span>`;
                  return `<div class="route-member-line"><span>${escapeHtml(m.playerName)}</span><span class="route-member-poke">${pokeLabel}</span></div>`;
                })
                .join('')
            : `<div class="route-member-empty">${escapeHtml(this.t('noEncounterRecorded'))}</div>`;

        const syncedRow =
          record?.syncedNickname && this.room.rules.syncNicknames
            ? `<div class="synced-nick-row">${escapeHtml(this.t('syncedNickname'))} <strong>${escapeHtml(record.syncedNickname)}</strong></div>`
            : '';

        const isCurrent = this.routeFilter === 'CURRENT' && route.id === currentRouteObj?.id;
        const encountersHtml = isNds
          ? this.renderDsRouteEncountersStrip(route, record, me)
          : this.renderRouteEncountersSection(route, record, me);

        return `
          <article class="route-card ${statusMeta.cls} ${isCurrent ? 'is-current' : ''}" data-route-card="${route.id}">
            ${isCurrent ? `<div class="route-eyebrow">${escapeHtml(this.t('currentLocation'))}</div>` : ''}
            <div class="route-card-header">
              <div class="route-title-col">
                <span class="route-name">${escapeHtml(route.name)}</span>
                <span class="route-cat">${escapeHtml(route.category)}</span>
              </div>
              <span class="route-status-label">
                <span class="route-status-dot" aria-hidden="true"></span>
                ${statusMeta.label}
              </span>
            </div>
            ${syncedRow}
            <div class="route-members">${membersHtml}</div>
            ${encountersHtml}
          </article>
        `;
      })
      .join('');

    container.querySelectorAll('[data-route-method]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [rIdStr, methodKey] = btn.dataset.routeMethod.split(':');
        this.routeMethodTabs.set(Number(rIdStr), methodKey);
        this.renderRouteMonitor();
      });
    });

    if (listToRender.length === 0) {
      const emptyMsg =
        this.routeFilter === 'DEAD'
          ? this.t('emptyDeadRoutes')
          : this.t('emptyRoutes');
      container.innerHTML = `<div class="muted" style="text-align:center; padding:22px 12px;">${escapeHtml(emptyMsg)}</div>`;
    }
  }

  renderRightPanel() {
    const container = document.getElementById('right-panel-content');
    if (!this.room) return;

    const isCoop = this.isRoomCoop();

    if (this.activeRightTab === 'teams') {
      if (!this.isNdsMode() && !this.localPose && this.romLoaded && this.bridge?.isReady()) {
        const freshPose = this._readEffectiveLocalPose();
        if (freshPose) this.localPose = freshPose;
      }
      const me = this.getMe();
      const isNds = this.isNdsMode();

      const renderPlayerCard = (m, routesObj) => {
        const isMe = m.id === this.playerId;
        const localHasRom = isNds ? this.ndsRomLoaded : this.romLoaded;
        const liveHasRom = isMe ? localHasRom : Boolean(m.connected && m.romHash);
        const liveRomTitle = isMe
          ? (localHasRom
              ? (isNds ? (this.ndsBridge?.romHeader?.gameName || this.ndsBridge?.romName) : (this.romCatalog?.header?.gameName || this.bridge?.romName))
              : null)
          : (m.connected ? m.romTitle : null);
        const livePartner = !isMe ? this.partnerStates.get(m.id) : null;
        const effectivePose = isMe ? (localHasRom ? this.localPose : null) : (m.connected ? (livePartner?.pose || m.pose) : null);
        const sameMapAsMe =
          !isMe &&
          localHasRom &&
          this.localPose &&
          effectivePose &&
          this.localPose.mapGroup === effectivePose.mapGroup &&
          this.localPose.mapNum === effectivePose.mapNum;

        const badgeCount = livePartner?.badges ?? m.badges ?? 0;
        let presenceHtml = '';
        if (!m.connected && !isMe) {
          presenceHtml = `
            <div class="player-presence-line">
              <span class="muted">${escapeHtml(this.t('disconnected'))}</span>
            </div>
          `;
        } else if (effectivePose) {
          const locName = escapeHtml(this.getPoseLocationName(effectivePose));
          const stateClass = effectivePose.inBattle
            ? 'presence-battle'
            : sameMapAsMe
              ? 'presence-same-map'
              : '';
          const statePrefix = effectivePose.inBattle
            ? this.t('inBattle')
            : sameMapAsMe
              ? this.t('sameMap')
              : this.t('exploring');
          presenceHtml = `
            <div class="player-presence-line">
              <span class="${stateClass}">${escapeHtml(statePrefix)} · ${locName}</span>
              ${liveRomTitle ? `<span class="mono" style="font-size:10px; color:var(--text-muted);">${escapeHtml(liveRomTitle.replace(/^Pokémon\s+/i, ''))}</span>` : ''}
            </div>
          `;
        } else if (liveHasRom && liveRomTitle) {
          presenceHtml = `
            <div class="player-presence-line">
              <span>${escapeHtml(liveRomTitle)}</span>
            </div>
          `;
        } else if (!liveHasRom) {
          presenceHtml = `
            <div class="player-presence-line">
              <span class="muted">${escapeHtml(this.t('noRomLoaded'))}</span>
            </div>
          `;
        }

        let partyHtml = '';
        const isStoryCoop = this.isStoryCoopRoom();
        const isSharedSave = this.isSharedSaveStoryCoop();
        const liveParty = Array.isArray(m.party) ? m.party : [];

        if (isSharedSave && !m.isHost) {
          partyHtml = `<div class="muted">${escapeHtml(this.t('sharedSaveNotice'))}</div>`;
        } else if (liveParty.length > 0) {
          partyHtml = `<div class="party-grid">${liveParty
            .map((p, idx) => {
              const ratio = p.maxHp > 0 ? Math.max(0, Math.min(1, p.hp / p.maxHp)) : 0;
              const hpCls = ratio > 0.5 ? 'hp-high' : ratio > 0.2 ? 'hp-mid' : 'hp-low';
              const spriteImg = this.renderSpriteImg(p.speciesId, p.speciesName, 'poke-sprite-mini', '');
              const slotTag = isSharedSave
                ? `<span class="party-slot-tag ${idx % 2 === 0 ? 'slot-p1' : 'slot-p2'}">${idx % 2 === 0 ? 'P1' : 'P2'}</span>`
                : '';
              return `
                <div class="party-mon-card ${p.hp === 0 ? 'fainted' : ''}">
                  ${spriteImg}
                  <div class="party-mon-info">
                    <div class="party-mon-top">
                      <span class="party-mon-name">${slotTag}${escapeHtml(p.nickname || p.speciesName)}</span>
                      <div class="party-mon-meta-row">
                        <span class="party-mon-meta">Lv.${p.level}</span>
                        <span class="party-mon-meta">${p.hp}/${p.maxHp}</span>
                      </div>
                    </div>
                    <div class="hp-track">
                      <div class="hp-fill ${hpCls}" style="transform:scaleX(${ratio.toFixed(3)})"></div>
                    </div>
                  </div>
                </div>
              `;
            })
            .join('')}</div>`;
        } else if (!liveHasRom) {
          partyHtml = `<div class="muted">${escapeHtml(isMe ? this.t('loadRomToSync') : (!m.connected ? this.t('disconnected') : this.t('waitingRom')))}</div>`;
        } else {
          partyHtml = `<div class="muted">${escapeHtml(this.t('waitingParty'))}</div>`;
        }

        const badgeControlHtml = `<span class="player-badges-meta">${escapeHtml(this.t('badgesCount', { count: badgeCount }))}</span>`;

        return `
          <div class="player-card ${sameMapAsMe ? 'is-partner-nearby' : ''}">
            <div class="player-card-top">
              <span class="player-identity">
                <span class="status-dot-sm ${m.connected ? 'online' : 'offline'}" aria-hidden="true"></span>
                <span>${escapeHtml(m.name)}</span>
                ${m.isHost ? '<span class="player-role">Host · P1</span>' : (isStoryCoop ? '<span class="player-role">P2</span>' : '')}
              </span>
              ${badgeControlHtml}
            </div>
            ${presenceHtml}
            ${partyHtml}
          </div>
        `;
      };

      const renderStoryCoopPanel = () => {
        if (!this.isRoomCoop()) return '';
        const sc = this.room.storyCoop || {};

        if (!this.isNdsMode()) {
          const ab = sc.activeBattle;
          if (!this.isGbaDualStoryCoop() || (!ab && !this._coopBattleActiveAsLeader && !this._coopBattleActiveAsPartner)) {
            return '';
          }
          const battleMode = this._getGbaBattleControlMode();
          const leftLabel = ab?.leftName || 'P1';
          const rightLabel = ab?.rightName || 'P2';
          return `
            <section class="story-coop-card" data-testid="gba-coop-battle-panel">
              <div class="story-coop-head">
                <span class="story-coop-title">Batalha 2v2 Sincronizada</span>
                <span class="story-coop-live-tag">Ao Vivo</span>
              </div>
              <div class="story-coop-meta-row">
                <span>Esq: ${escapeHtml(leftLabel)}</span>
                <span>Dir: ${escapeHtml(rightLabel)}</span>
              </div>
              <div class="story-coop-mode-group">
                <button
                  type="button"
                  class="story-coop-mode-btn ${battleMode === 'auto' ? 'active' : ''}"
                  data-gba-battle-mode="auto"
                >Auto-Turno</button>
                <button
                  type="button"
                  class="story-coop-mode-btn ${battleMode === 'shared' ? 'active' : ''}"
                  data-gba-battle-mode="shared"
                >Controle Livre</button>
              </div>
            </section>
          `;
        }

        if (!this.isStoryCoopRoom()) return '';

        const host = this.room.players?.find((p) => p.isHost);
        const guest = this.room.players?.find((p) => !p.isHost);
        const activeCtrl = this.room.players?.find((p) => p.id === sc.activeControllerId) || host;
        const isHost = Boolean(me?.isHost);
        const isShared = sc.controlMode !== 'turn';
        const hostReady = this.isStoryCoopHost()
          ? (isNds ? this.ndsRomLoaded : this.romLoaded)
          : Boolean(sc.hostStreaming || this._coopGuestStreaming || host?.romHash);

        const liveLabel = hostReady
          ? (this.isStoryCoopHost() ? 'Save Único · Ao Vivo' : 'Conectado ao Save')
          : 'Aguardando ROM';
        const dbLabel = sc.doubleBattleActive
          ? 'Batalha em Dupla Ativa!'
          : sc.doubleBattlesPatched > 0
            ? `${sc.doubleBattlesPatched} Batalhas em Dupla`
            : 'Batalhas em Dupla (Auto)';

        const otherPlayer = isHost ? guest : host;
        const canPass = Boolean(otherPlayer && (isHost || isShared || sc.activeControllerId === this.playerId));
        const passTargetId =
          sc.activeControllerId === this.playerId
            ? (otherPlayer?.id || '')
            : this.playerId;
        const passBtnLabel =
          sc.activeControllerId === this.playerId
            ? `Passar para ${otherPlayer?.name || 'Parceiro'}`
            : 'Assumir Controle';

        return `
          <section class="story-coop-card" data-testid="story-coop-panel">
            <div class="story-coop-head">
              <span class="story-coop-title">Save Único Co-op</span>
              <span class="story-coop-live-tag ${hostReady ? '' : 'is-waiting'}">${escapeHtml(liveLabel)}</span>
            </div>
            <div class="story-coop-meta-row">
              <span>Treinadores 2+</span>
              <span class="story-coop-double-badge ${sc.doubleBattleActive ? 'is-active' : ''}">${escapeHtml(dbLabel)}</span>
            </div>
            <div class="story-coop-mode-group">
              <button
                type="button"
                class="story-coop-mode-btn ${isShared ? 'active' : ''}"
                data-coop-mode="shared"
                ${isHost ? '' : 'disabled'}
              >Controle Conjunto</button>
              <button
                type="button"
                class="story-coop-mode-btn ${!isShared ? 'active' : ''}"
                data-coop-mode="turn"
                ${isHost ? '' : 'disabled'}
              >Por Turno</button>
            </div>
            ${
              !isShared
                ? `<div class="story-coop-turn-row">
                    <span class="story-coop-controller-text">Vez de: ${escapeHtml(activeCtrl?.name || 'Host')}</span>
                    ${
                      canPass && passTargetId
                        ? `<button type="button" class="btn-xs" data-coop-pass="${escapeHtml(passTargetId)}">${escapeHtml(passBtnLabel)}</button>`
                        : ''
                    }
                  </div>`
                : `<p class="story-coop-hint">Os dois jogadores controlam o mesmo save juntos. Nas Batalhas em Dupla, P1 escolhe o slot da esquerda e P2 o da direita.</p>`
            }
          </section>
        `;
      };

      const renderGroupBox = ({ title, members, maxCount, routesObj, switchTeamId = null, emptyMsg }) => {
        const routeList = Object.values(routesObj || {});
        const activeLinks = routeList.filter((r) => r.linkStatus === 'LINKED' || r.linkStatus === 'PARTIAL');
        const pendingReleases = routeList.filter((r) => r.linkStatus === 'DEAD_PENDING_RELEASE');

        return `
          <section class="team-box">
            <div class="team-box-header">
              <h4>
                ${escapeHtml(title)}
                <span class="team-count">(${members.length}/${maxCount})</span>
              </h4>
              ${switchTeamId ? `<button class="btn-xs" type="button" data-join-team="${switchTeamId}">Entrar</button>` : ''}
            </div>

            ${members.length ? members.map((m) => renderPlayerCard(m, routesObj)).join('') : `<div class="muted">${escapeHtml(emptyMsg)}</div>`}

            ${
              pendingReleases.length
                ? `<div class="release-warning">Atenção: ${pendingReleases.length} rota(s) aguardando Release obrigatório.</div>`
                : ''
            }

            <div class="team-links-preview">
              <div class="sub-label">${escapeHtml(this.t('activeLinks', { count: activeLinks.length }))}</div>
              ${
                activeLinks.length
                  ? activeLinks
                      .map(
                        (lk) => `
                          <div class="link-row">
                            <strong>${escapeHtml(lk.routeName)}</strong>${lk.syncedNickname ? ` · "${escapeHtml(lk.syncedNickname)}"` : ''}
                          </div>
                        `
                      )
                      .join('')
                  : `<div class="muted">${escapeHtml(this.t('noLinksYet'))}</div>`
              }
            </div>
          </section>
        `;
      };

      if (isCoop) {
        const maxPlayers = this.room.formatMeta?.maxPlayers || 2;
        const coopTitle = maxPlayers === 2 ? this.t('coopDuo') : this.t('coopSquad');
        container.innerHTML =
          renderStoryCoopPanel() +
          renderGroupBox({
            title: coopTitle,
            members: this.room.players,
            maxCount: maxPlayers,
            routesObj: this.room.routes || {},
            emptyMsg: this.t('waitingRom')
          });

        container.querySelectorAll('[data-link-partner-select]').forEach((sel) => {
          sel.addEventListener('change', () => {
            this._selectedLinkPartnerId = sel.value || '';
          });
        });

        container.querySelectorAll('[data-link-cable-toggle]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.toggleLinkCableSession();
          });
        });

        container.querySelectorAll('[data-link4-start]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.startLink4AsHost({ includeAllConnected: true });
          });
        });

        container.querySelectorAll('[data-link4-ready]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.toggleLink4Ready();
          });
        });

        container.querySelectorAll('[data-link4-stop]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.stopLink4Local({ notifyServer: true, reloadSinglePlayer: true });
          });
        });

        container.querySelectorAll('[data-link4-sync-saves]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (this.link4Host?.active) {
              this.link4Host.syncAllSaves({ force: true });
              this.showToast('Saves sincronizados para todos os jogadores!', 'info');
            }
          });
        });

        container.querySelectorAll('[data-link4-export-save]').forEach((btn) => {
          btn.addEventListener('click', () => {
            let ok = false;
            if (this.link4Guest?.lastSaveBase64) {
              ok = this.link4Guest.exportSaveFile(this.link4Guest.romTitle || 'quetzal_guest');
            } else if (this.room?.id) {
              const stored = loadGuestSaveFromStorage(this.room.id, this.getRoomLink4()?.romTitle || '');
              if (stored?.saveBase64) {
                const bytes = base64ToUint8(stored.saveBase64);
                ok = this._downloadBytesAsSave(bytes, stored.romTitle || 'quetzal_guest');
              }
            }
            this.showToast(
              ok ? 'Save (.sav) exportado!' : 'Nenhum save sincronizado ainda.',
              ok ? 'info' : 'warning'
            );
          });
        });

        container.querySelectorAll('[data-coop-mode]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (!me?.isHost) return;
            this.socket.send({
              type: 'COOP_SET_CONTROL',
              controlMode: btn.dataset.coopMode
            });
          });
        });

        container.querySelectorAll('[data-coop-pass]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.socket.send({
              type: 'COOP_SET_CONTROL',
              activeControllerId: btn.dataset.coopPass
            });
          });
        });

        container.querySelectorAll('[data-gba-battle-mode]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.socket.send({
              type: 'COOP_BATTLE_CONTROL_MODE',
              battleControlMode: btn.dataset.gbaBattleMode
            });
          });
        });
      } else {
        const teamsHtml = (this.room.formatMeta?.teams || [])
          .map((teamId) => {
            const members = this.room.players.filter((p) => p.team === teamId);
            const canSwitch = me && me.team !== teamId && (this.room.formatMeta?.teams?.length || 0) > 1;
            return renderGroupBox({
              title: `Time ${teamId}`,
              members,
              maxCount: this.room.formatMeta.perTeam,
              routesObj: this.room.teamRoutes?.[teamId] || {},
              switchTeamId: canSwitch ? teamId : null,
              emptyMsg: 'Aguardando jogadores neste time.'
            });
          })
          .join('');

        container.innerHTML = teamsHtml;
        container.querySelectorAll('[data-join-team]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.socket.send({ type: 'SWITCH_TEAM', team: btn.dataset.joinTeam });
          });
        });
      }
    } else if (this.activeRightTab === 'items') {
      if (!this.isNdsMode() && !this.localPose && this.romLoaded && this.bridge?.isReady()) {
        const freshPose = this._readEffectiveLocalPose();
        if (freshPose) this.localPose = freshPose;
      }
      const hostPlayerForItems = this.isStoryCoopRoom() ? this.room?.players?.find((p) => p.isHost) : null;
      const hostLivePoseForItems =
        !this.isNdsMode() && this._coopGuestStreaming && hostPlayerForItems
          ? (this.partnerStates.get(hostPlayerForItems.id)?.pose || hostPlayerForItems.pose || null)
          : null;
      const poseOwnerId = hostLivePoseForItems && hostPlayerForItems ? hostPlayerForItems.id : this.playerId;
      const flagsBlock = !this.isNdsMode() && this.romLoaded ? this.monitor.readSaveFlagsBlock() : null;
      const varsBlock = !this.isNdsMode() && this.romLoaded ? this.monitor.readSaveVarsBlock() : null;
      const pose = !this.isNdsMode() ? (this.localPose || hostLivePoseForItems || null) : null;
      const liveLoc = pose ? getFireRedLocationItems(pose.mapGroup, pose.mapNum) : null;
      const sameMapPartners = pose
        ? [...this.partnerStates.values()].filter(
            (ps) =>
              ps?.pose &&
              ps.id !== poseOwnerId &&
              ps.pose.mapGroup === pose.mapGroup &&
              ps.pose.mapNum === pose.mapNum
          )
        : [];

      let activeLoc = liveLoc;
      if (this.itemsManualSection && FIRERED_SECTION_ITEMS[this.itemsManualSection]) {
        const s = FIRERED_SECTION_ITEMS[this.itemsManualSection];
        activeLoc = {
          mapKey: liveLoc?.section === this.itemsManualSection ? liveLoc.mapKey : '',
          mapName: liveLoc?.section === this.itemsManualSection ? liveLoc.mapName : s.name,
          section: this.itemsManualSection,
          sectionName: s.name,
          ground: s.ground || [],
          hidden: s.hidden || [],
          npcs: s.npcs || [],
          trades: s.trades || [],
          tutors: s.tutors || [],
          services: s.services || [],
          statics: s.statics || [],
          shops: s.shops || []
        };
      } else if (!activeLoc) {
        const firstSectionEntry = Object.entries(FIRERED_SECTION_ITEMS)[0] || null;
        const fallbackKey = firstSectionEntry ? firstSectionEntry[0] : 'AREA_0_0';
        const fallback = firstSectionEntry ? firstSectionEntry[1] : null;
        activeLoc = {
          mapKey: '',
          mapName: fallback?.name || 'Mapa Atual',
          section: fallbackKey,
          sectionName: fallback?.name || 'Mapa Atual',
          ground: fallback?.ground || [],
          hidden: fallback?.hidden || [],
          npcs: fallback?.npcs || [],
          trades: fallback?.trades || [],
          tutors: fallback?.tutors || [],
          services: fallback?.services || [],
          statics: fallback?.statics || [],
          shops: fallback?.shops || []
        };
      }

      const enrichItem = (it, kind, idx) => {
        let collected = false;
        if (kind !== 'service') {
          if (flagsBlock && it.flag !== null && it.flag !== undefined) {
            collected = this.monitor.isFlagSet(it.flag, flagsBlock);
          } else if (varsBlock && it.var !== null && it.var !== undefined) {
            collected = this.monitor.getVar(it.var, varsBlock) >= (it.varMin ?? 1);
          }
        }
        const onSameMap = Boolean(pose && liveLoc && it.mapKey === liveLoc.mapKey);
        const rel = onSameMap ? formatRelativeItemPosition(pose.x, pose.y, it.x, it.y) : null;
        return {
          ...it,
          kind,
          uid: `${kind}:${it.mapKey}:${it.x}:${it.y}:${idx}`,
          collected,
          onSameMap,
          rel
        };
      };

      const groundList = (activeLoc.ground || []).map((it, idx) => enrichItem(it, 'ground', idx));
      const hiddenList = (activeLoc.hidden || []).map((it, idx) => enrichItem(it, 'hidden', idx));
      const npcList = (activeLoc.npcs || []).map((it, idx) => enrichItem(it, 'npc', idx));
      const tradeList = (activeLoc.trades || []).map((it, idx) => enrichItem(it, 'trade', idx));
      const tutorList = (activeLoc.tutors || []).map((it, idx) => enrichItem(it, 'tutor', idx));
      const serviceList = (activeLoc.services || []).map((it, idx) => enrichItem(it, 'service', idx));
      const staticList = (activeLoc.statics || []).map((it, idx) => enrichItem(it, 'static', idx));
      const shopsList = activeLoc.shops || [];

      const sortCollectibles = (a, b) => {
        if (a.collected !== b.collected) return a.collected ? 1 : -1;
        if (a.onSameMap !== b.onSameMap) return a.onSameMap ? -1 : 1;
        const da = a.rel ? a.rel.dist : 9999;
        const db = b.rel ? b.rel.dist : 9999;
        return da - db;
      };
      groundList.sort(sortCollectibles);
      hiddenList.sort(sortCollectibles);
      npcList.sort(sortCollectibles);
      tradeList.sort(sortCollectibles);
      tutorList.sort(sortCollectibles);
      serviceList.sort(sortCollectibles);
      staticList.sort(sortCollectibles);

      const trackableAll = [...groundList, ...hiddenList, ...npcList, ...tradeList, ...tutorList, ...staticList];
      const totalCollectibles = trackableAll.length;
      const collectedCount = trackableAll.filter((i) => i.collected).length;

      const allSectionsSorted = Object.entries(FIRERED_SECTION_ITEMS)
        .map(([secKey, s]) => ({ secKey, name: s.name }))
        .sort((a, b) => a.name.localeCompare(b.name));

      const sameMapItems = [
        ...groundList,
        ...hiddenList,
        ...npcList,
        ...tradeList,
        ...tutorList,
        ...serviceList,
        ...staticList
      ].filter((i) => i.onSameMap);
      const kindColor = (it) => {
        if (it.collected) return '#475569';
        if (it.kind === 'ground') return '#f87171';
        if (it.kind === 'hidden') return '#fbbf24';
        if (it.kind === 'npc') return '#c084fc';
        if (it.kind === 'trade') return '#38bdf8';
        if (it.kind === 'tutor') return '#fb923c';
        if (it.kind === 'service') return '#2dd4bf';
        if (it.kind === 'static') return '#f43f5e';
        return '#fbbf24';
      };

      const kindTooltip = (it) => {
        if (it.kind === 'npc') return `${it.npc || 'NPC'}: ${it.item} (${it.x}, ${it.y})`;
        if (it.kind === 'trade') return `Troca (${it.npc}): ${it.give} → ${it.receive} (${it.x}, ${it.y})`;
        if (it.kind === 'tutor') return `Tutor: ${it.move} (${it.x}, ${it.y})`;
        if (it.kind === 'service') return `${it.npc}: ${it.service} (${it.x}, ${it.y})`;
        if (it.kind === 'static') return `${it.species} Lv.${it.level} (${it.x}, ${it.y})`;
        return `${it.item} (${it.x}, ${it.y})`;
      };

      const W = 220;
      const H = 126;
      const cx = W / 2;
      const cy = H / 2;
      const isLiveRadar = Boolean(pose && (!this.itemsManualSection || liveLoc?.section === this.itemsManualSection));

      const allSectionCoordItems = [
        ...groundList,
        ...hiddenList,
        ...npcList,
        ...tradeList,
        ...tutorList,
        ...serviceList,
        ...staticList
      ].filter((it) => Number.isFinite(Number(it.x)) && Number.isFinite(Number(it.y)));

      let radarItems = [];
      let originX = 0;
      let originY = 0;
      let partnerPoints = [];

      if (isLiveRadar) {
        radarItems = sameMapItems.map((it) => ({
          ...it,
          dx: it.rel.dx,
          dy: it.rel.dy
        }));
        originX = pose.x;
        originY = pose.y;
        partnerPoints = sameMapPartners.map((ps) => ({
          name: ps.name || 'Parceiro',
          x: ps.pose.x,
          y: ps.pose.y,
          dx: Number(ps.pose.x) - Number(pose.x),
          dy: Number(ps.pose.y) - Number(pose.y)
        }));
      } else if (allSectionCoordItems.length > 0) {
        const preferredMapKey = activeLoc.mapKey || allSectionCoordItems[0].mapKey || '';
        const previewGroup = preferredMapKey
          ? allSectionCoordItems.filter((it) => it.mapKey === preferredMapKey)
          : allSectionCoordItems;
        const sourceList = previewGroup.length > 0 ? previewGroup : allSectionCoordItems;
        const xs = sourceList.map((it) => Number(it.x));
        const ys = sourceList.map((it) => Number(it.y));
        originX = (Math.min(...xs) + Math.max(...xs)) / 2;
        originY = (Math.min(...ys) + Math.max(...ys)) / 2;
        radarItems = sourceList.map((it) => ({
          ...it,
          dx: Number(it.x) - originX,
          dy: Number(it.y) - originY
        }));
      }

      const maxRange = Math.max(
        10,
        ...radarItems.map((i) => Math.max(Math.abs(i.dx), Math.abs(i.dy))),
        ...partnerPoints.map((p) => Math.max(Math.abs(p.dx), Math.abs(p.dy)))
      );
      const scaleX = (W / 2 - 14) / maxRange;
      const scaleY = (H / 2 - 12) / maxRange;

      // Draw collected items first so uncollected markers and selected highlights stay on top
      const radarOrdered = [...radarItems].sort((a, b) => {
        const aSel = this.itemsSelectedKey === a.uid ? 1 : 0;
        const bSel = this.itemsSelectedKey === b.uid ? 1 : 0;
        if (aSel !== bSel) return aSel - bSel;
        if (a.collected !== b.collected) return a.collected ? -1 : 1;
        return 0;
      });

      const dotsSvg = radarOrdered
        .map((it) => {
          const px = Math.round(cx + it.dx * scaleX);
          const py = Math.round(cy + it.dy * scaleY);
          const isSel = this.itemsSelectedKey === it.uid;
          const color = kindColor(it);
          const tip = kindTooltip(it);
          const selRing = isSel
            ? `<circle cx="${px}" cy="${py}" r="8.5" fill="none" stroke="#38bdf8" stroke-width="1.5" />`
            : '';

          if (it.kind === 'npc' || it.kind === 'trade' || it.kind === 'tutor') {
            const r = isSel ? 5.5 : 4.5;
            const pts = `${px},${py - r} ${px + r},${py} ${px},${py + r} ${px - r},${py}`;
            return `
              ${selRing}
              <polygon points="${pts}" fill="${color}" stroke="#06120e" stroke-width="1" data-radar-kind="${it.kind}" data-radar-uid="${escapeHtml(it.uid)}">
                <title>${escapeHtml(tip)}</title>
              </polygon>
            `;
          }
          if (it.kind === 'service') {
            const s = isSel ? 8 : 6.5;
            const half = s / 2;
            return `
              ${selRing}
              <rect x="${(px - half).toFixed(1)}" y="${(py - half).toFixed(1)}" width="${s}" height="${s}" rx="1.5" fill="${color}" stroke="#06120e" stroke-width="1" data-radar-kind="service" data-radar-uid="${escapeHtml(it.uid)}">
                <title>${escapeHtml(tip)}</title>
              </rect>
            `;
          }
          if (it.kind === 'static') {
            const r = isSel ? 5 : 4;
            const pulse = !it.collected
              ? `<circle cx="${px}" cy="${py}" r="${r + 2.5}" fill="none" stroke="${color}" stroke-opacity="0.55" stroke-width="1.2" />`
              : '';
            return `
              ${selRing}
              ${pulse}
              <circle cx="${px}" cy="${py}" r="${r}" fill="${color}" stroke="#fff1f2" stroke-width="1" data-radar-kind="static" data-radar-uid="${escapeHtml(it.uid)}">
                <title>${escapeHtml(tip)}</title>
              </circle>
            `;
          }
          return `
            ${selRing}
            <circle cx="${px}" cy="${py}" r="${isSel ? 4.5 : 3.5}" fill="${color}" stroke="#06120e" stroke-width="1" data-radar-kind="${it.kind}" data-radar-uid="${escapeHtml(it.uid)}">
              <title>${escapeHtml(tip)}</title>
            </circle>
          `;
        })
        .join('');

      const partnersSvg = partnerPoints
        .map((p) => {
          const px = Math.round(cx + p.dx * scaleX);
          const py = Math.round(cy + p.dy * scaleY);
          return `
            <circle cx="${px}" cy="${py}" r="4.2" fill="#f472b6" stroke="#06120e" stroke-width="1" data-radar-kind="partner">
              <title>${escapeHtml(p.name)} (${p.x}, ${p.y})</title>
            </circle>
          `;
        })
        .join('');

      const presentKinds = new Set(radarItems.map((i) => i.kind));
      const hasCollected = radarItems.some((i) => i.collected);
      const legendParts = [];
      if (isLiveRadar) {
        legendParts.push('<span><i class="items-radar-dot" style="background:#34d399"></i>Você</span>');
      }
      if (partnerPoints.length > 0) {
        legendParts.push('<span><i class="items-radar-dot" style="background:#f472b6"></i>Parceiro</span>');
      }
      if (presentKinds.has('ground')) {
        legendParts.push('<span><i class="items-radar-dot" style="background:#f87171"></i>Chão</span>');
      }
      if (presentKinds.has('hidden')) {
        legendParts.push('<span><i class="items-radar-dot" style="background:#fbbf24"></i>Oculto</span>');
      }
      if (presentKinds.has('npc')) {
        legendParts.push('<span><i class="items-radar-dot is-diamond" style="background:#c084fc"></i>NPC</span>');
      }
      if (presentKinds.has('trade')) {
        legendParts.push('<span><i class="items-radar-dot is-diamond" style="background:#38bdf8"></i>Troca</span>');
      }
      if (presentKinds.has('tutor')) {
        legendParts.push('<span><i class="items-radar-dot is-diamond" style="background:#fb923c"></i>Tutor</span>');
      }
      if (presentKinds.has('service')) {
        legendParts.push('<span><i class="items-radar-dot is-square" style="background:#2dd4bf"></i>Serviço</span>');
      }
      if (presentKinds.has('static')) {
        legendParts.push('<span><i class="items-radar-dot" style="background:#f43f5e"></i>Fixo</span>');
      }
      if (hasCollected) {
        legendParts.push('<span><i class="items-radar-dot" style="background:#475569"></i>Feito</span>');
      }

      const facingAngle = pose
        ? (pose.facing === 'right' ? 90 : pose.facing === 'down' ? 180 : pose.facing === 'left' ? 270 : 0)
        : 0;

      const playerSvg = isLiveRadar
        ? `<g transform="rotate(${facingAngle} ${cx} ${cy})" data-facing="${escapeHtml(pose.facing || 'down')}">
             <path d="M ${cx} ${cy} L ${cx - 12} ${cy - 24} A 26 26 0 0 1 ${cx + 12} ${cy - 24} Z" fill="rgba(52,211,153,0.18)" />
             <polygon points="${cx},${cy - 6} ${cx + 4.5},${cy + 4.5} ${cx},${cy + 2} ${cx - 4.5},${cy + 4.5}" fill="#34d399" stroke="#052e16" stroke-width="1" />
           </g>`
        : `<circle cx="${cx}" cy="${cy}" r="3.5" fill="none" stroke="rgba(52,211,153,0.55)" stroke-width="1.2" />`;

      let radarStatusNote = '';
      if (!pose) {
        radarStatusNote = 'Carregue a ROM para rastrear sua posição ao vivo.';
      } else if (!isLiveRadar) {
        radarStatusNote = `Prévia de ${activeLoc.sectionName} · Você está em ${liveLoc?.sectionName || 'outro mapa'}.`;
      } else if (sameMapItems.length === 0) {
        radarStatusNote =
          totalCollectibles > 0
            ? `Nenhum item direto nesta subárea · ${totalCollectibles} recurso(s) em outras áreas.`
            : 'Área limpa — nenhum item direto neste mapa.';
      }

      const radarTitle = isLiveRadar ? '' : `Radar · ${activeLoc.sectionName}`;
      const radarRightMeta = pose ? `Coordenadas (${pose.x}, ${pose.y})` : 'Aguardando posição';

      const radarHtml = `
        <div class="items-radar-card" data-testid="items-radar">
          <div class="items-radar-head${radarTitle ? '' : ' is-solo-meta'}">
            ${radarTitle ? `<span>${escapeHtml(radarTitle)}</span>` : ''}
            <span class="items-radar-coords">${escapeHtml(radarRightMeta)}</span>
          </div>
          <svg class="items-radar-svg" viewBox="0 0 ${W} ${H}" aria-label="Radar de itens e NPCs no mapa">
            <line x1="${cx}" y1="0" x2="${cx}" y2="${H}" stroke="rgba(52,211,153,0.18)" stroke-dasharray="3 3" />
            <line x1="0" y1="${cy}" x2="${W}" y2="${cy}" stroke="rgba(52,211,153,0.18)" stroke-dasharray="3 3" />
            <circle cx="${cx}" cy="${cy}" r="28" fill="none" stroke="rgba(52,211,153,0.14)" />
            <circle cx="${cx}" cy="${cy}" r="54" fill="none" stroke="rgba(52,211,153,0.10)" />
            ${dotsSvg}
            ${partnersSvg}
            ${playerSvg}
          </svg>
          ${radarStatusNote ? `<div class="items-radar-note">${escapeHtml(radarStatusNote)}</div>` : ''}
          ${legendParts.length > 0 ? `<div class="items-radar-legend">${legendParts.join('')}</div>` : ''}
        </div>
      `;

      const renderCollectibleCard = (it) => {
        let titleText = '';
        let subHint = '';
        let pillClass = 'hidden-item';
        let pillText = '';

        if (it.kind === 'ground') {
          titleText = `${it.item}${it.qty > 1 ? ` ×${it.qty}` : ''}`;
          pillClass = it.collected ? 'collected' : 'ground';
          pillText = it.collected ? 'Coletado ✓' : 'Chão';
        } else if (it.kind === 'hidden') {
          titleText = `${it.item}${it.qty > 1 ? ` ×${it.qty}` : ''}`;
          pillClass = it.collected ? 'collected' : 'hidden-item';
          pillText = it.collected ? 'Coletado ✓' : it.underfoot ? 'Sob os pés' : 'Escondido';
        } else if (it.kind === 'npc') {
          titleText = `${it.item}${it.qty > 1 ? ` ×${it.qty}` : ''}`;
          pillClass = it.collected ? 'collected' : 'npc-gift';
          pillText = it.collected ? 'Coletado ✓' : `NPC · ${it.npc || 'Presente'}`;
        } else if (it.kind === 'trade') {
          titleText = `${it.give} → ${it.receive}`;
          const nickPart = it.nickname ? `"${it.nickname}"` : '';
          const itemPart = it.heldItem ? `segura ${it.heldItem}` : '';
          subHint = [nickPart, itemPart].filter(Boolean).join(' · ');
          pillClass = it.collected ? 'collected' : 'trade-npc';
          pillText = it.collected ? 'Trocado ✓' : `Troca · ${it.npc || 'NPC'}`;
        } else if (it.kind === 'tutor') {
          titleText = it.move;
          pillClass = it.collected ? 'collected' : 'move-tutor';
          pillText = it.collected ? 'Ensinado ✓' : it.npc === 'Copycat' ? 'Tutor · Copycat' : 'Tutor · 1×';
        } else if (it.kind === 'service') {
          titleText = it.npc;
          subHint = it.service || '';
          pillClass = 'service-npc';
          pillText = 'Serviço';
        } else if (it.kind === 'static') {
          titleText = `${it.legendary ? '★ ' : ''}${it.species} (Lv.${it.level})`;
          subHint = it.note || '';
          pillClass = it.collected ? 'collected' : 'static-enc';
          pillText = it.collected ? 'Concluído ✓' : it.legendary ? 'Lendário' : 'Encontro';
        }

        const locLabel = it.onSameMap
          ? `X:${it.x} Y:${it.y}`
          : `${it.mapName} · X:${it.x} Y:${it.y}`;
        const compassHtml =
          it.rel && !it.collected
            ? `<span class="item-compass-pill">${escapeHtml(it.rel.arrow)} ${escapeHtml(it.rel.label)}</span>`
            : '';

        return `
          <div class="item-row-card ${it.collected ? 'is-collected' : ''} ${this.itemsSelectedKey === it.uid ? 'is-selected' : ''}" data-item-uid="${escapeHtml(it.uid)}">
            <div class="item-row-top">
              <span class="item-row-name">${escapeHtml(titleText)}</span>
              <span class="item-kind-pill ${pillClass}">${escapeHtml(pillText)}</span>
            </div>
            ${subHint ? `<div class="item-row-sub">${escapeHtml(subHint)}</div>` : ''}
            <div class="item-row-meta">
              <span>${escapeHtml(locLabel)}</span>
              ${compassHtml}
            </div>
          </div>
        `;
      };

      const filter = this.itemsFilter || 'all';
      const showGround = filter === 'all' || filter === 'ground';
      const showHidden = filter === 'all' || filter === 'hidden';
      const showNpcs = filter === 'all' || filter === 'npc';
      const showTrades = filter === 'all' || filter === 'trade';
      const showTutors = filter === 'all' || filter === 'tutor';
      const showServices = filter === 'all' || filter === 'service';
      const showStatics = filter === 'all' || filter === 'static';
      const showShops = filter === 'all' || filter === 'shops';

      const groundHtml =
        showGround && groundList.length > 0
          ? `<div class="items-group-title"><span>Chão (Poké Balls)</span><span>${groundList.filter((i) => i.collected).length}/${groundList.length}</span></div>${groundList.map(renderCollectibleCard).join('')}`
          : '';

      const hiddenHtml =
        showHidden && hiddenList.length > 0
          ? `<div class="items-group-title"><span>Itens Escondidos</span><span>${hiddenList.filter((i) => i.collected).length}/${hiddenList.length}</span></div>${hiddenList.map(renderCollectibleCard).join('')}`
          : '';

      const npcsHtml =
        showNpcs && npcList.length > 0
          ? `<div class="items-group-title"><span>NPCs que dão itens</span><span>${npcList.filter((i) => i.collected).length}/${npcList.length}</span></div>${npcList.map(renderCollectibleCard).join('')}`
          : '';

      const tradesHtml =
        showTrades && tradeList.length > 0
          ? `<div class="items-group-title"><span>NPCs de Troca</span><span>${tradeList.filter((i) => i.collected).length}/${tradeList.length}</span></div>${tradeList.map(renderCollectibleCard).join('')}`
          : '';

      const tutorsHtml =
        showTutors && tutorList.length > 0
          ? `<div class="items-group-title"><span>Move Tutors</span><span>${tutorList.filter((i) => i.collected).length}/${tutorList.length}</span></div>${tutorList.map(renderCollectibleCard).join('')}`
          : '';

      const servicesHtml =
        showServices && serviceList.length > 0
          ? `<div class="items-group-title"><span>Serviços & Utilidades</span><span>${serviceList.length}</span></div>${serviceList.map(renderCollectibleCard).join('')}`
          : '';

      const staticsHtml =
        showStatics && staticList.length > 0
          ? `<div class="items-group-title"><span>Encontros Fixos & Lendários</span><span>${staticList.filter((i) => i.collected).length}/${staticList.length}</span></div>${staticList.map(renderCollectibleCard).join('')}`
          : '';

      const shopsHtml =
        showShops && shopsList.length > 0
          ? `
            <div class="items-group-title"><span>Lojas & Balcões</span><span>${shopsList.length}</span></div>
            ${shopsList
              .map(
                (shop) => `
                  <div class="shop-card">
                    <div class="shop-card-title">${escapeHtml(shop.label)}</div>
                    ${shop.items
                      .map((si) => {
                        const priceText =
                          si.price > 0
                            ? shop.currency === 'coins'
                              ? `${si.price.toLocaleString('pt-BR')} Coins`
                              : `₽ ${si.price.toLocaleString('pt-BR')}`
                            : 'Grátis';
                        return `
                          <div class="shop-item-row">
                            <span>${escapeHtml(si.item)}</span>
                            <span class="shop-item-price">${escapeHtml(priceText)}</span>
                          </div>
                        `;
                      })
                      .join('')}
                  </div>
                `
              )
              .join('')}
          `
          : '';

      const emptyMsg =
        !groundHtml && !hiddenHtml && !npcsHtml && !tradesHtml && !tutorsHtml && !servicesHtml && !staticsHtml && !shopsHtml
          ? '<p class="muted" style="text-align:center; padding:12px 4px;">Nenhum recurso nesta categoria para esta área.</p>'
          : '';

      const filterBtns = [
        { id: 'all', label: 'Todos', always: true },
        { id: 'ground', label: `Chão (${groundList.length})`, count: groundList.length, always: true },
        { id: 'hidden', label: `Ocultos (${hiddenList.length})`, count: hiddenList.length, always: true },
        { id: 'npc', label: `NPCs (${npcList.length})`, count: npcList.length, always: true },
        { id: 'trade', label: `Trocas (${tradeList.length})`, count: tradeList.length },
        { id: 'tutor', label: `Tutores (${tutorList.length})`, count: tutorList.length },
        { id: 'service', label: `Serviços (${serviceList.length})`, count: serviceList.length },
        { id: 'static', label: `Fixos (${staticList.length})`, count: staticList.length },
        { id: 'shops', label: `Lojas (${shopsList.length})`, count: shopsList.length, always: true }
      ].filter((b) => b.always || b.count > 0 || filter === b.id);

      container.innerHTML = `
        <div class="items-panel" data-testid="firered-items-panel">
          <div class="items-header-card">
            <div class="items-header-top">
              <span class="items-city-title">${escapeHtml(activeLoc.sectionName)}</span>
              <span class="items-coord-badge">${pose ? `X:${pose.x} Y:${pose.y}` : '32-bit'}</span>
            </div>
            <div class="items-submap-row">
              <span>${escapeHtml(activeLoc.mapName)}</span>
              <span>${totalCollectibles > 0 ? `${collectedCount}/${totalCollectibles} feitos` : `${shopsList.length + serviceList.length} recurso(s)`}</span>
            </div>
            <select id="items-section-select" class="items-section-select" aria-label="Escolher área do radar">
              <option value="" ${!this.itemsManualSection ? 'selected' : ''}>Mapa Atual</option>
              ${allSectionsSorted
                .map(
                  (s) =>
                    `<option value="${escapeHtml(s.secKey)}" ${this.itemsManualSection === s.secKey ? 'selected' : ''}>${escapeHtml(s.name)}</option>`
                )
                .join('')}
            </select>
          </div>

          ${radarHtml}

          <div class="items-filter-bar" role="tablist" aria-label="Filtrar recursos">
            ${filterBtns
              .map(
                (b) =>
                  `<button type="button" class="items-filter-btn ${filter === b.id ? 'active' : ''}" data-items-filter="${b.id}">${escapeHtml(b.label)}</button>`
              )
              .join('')}
          </div>

          ${groundHtml}
          ${hiddenHtml}
          ${npcsHtml}
          ${tradesHtml}
          ${tutorsHtml}
          ${servicesHtml}
          ${staticsHtml}
          ${shopsHtml}
          ${emptyMsg}
        </div>
      `;

      container.querySelector('#items-section-select')?.addEventListener('change', (ev) => {
        this.itemsManualSection = ev.target.value || '';
        this.itemsSelectedKey = '';
        this.renderRightPanel();
      });

      container.querySelectorAll('[data-items-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.itemsFilter = btn.dataset.itemsFilter || 'all';
          this.renderRightPanel();
        });
      });

      container.querySelectorAll('[data-item-uid], [data-radar-uid]').forEach((el) => {
        el.addEventListener('click', () => {
          const uid = el.dataset.itemUid || el.dataset.radarUid || '';
          this.itemsSelectedKey = this.itemsSelectedKey === uid ? '' : uid;
          this.renderRightPanel();
        });
      });
    } else if (this.activeRightTab === 'stats') {
      const liveParty = !this.isNdsMode() && this.romLoaded && this.bridge.isReady()
        ? (this._localPartyDetailed?.length ? this._localPartyDetailed : this.monitor.readParty())
        : [];
      const party = Array.isArray(liveParty) ? liveParty : [];

      if (this.isNdsMode()) {
        container.innerHTML = `
          <div class="eviv-panel" data-testid="eviv-stats-panel">
            <p class="muted" style="text-align:center; padding:14px 6px;">
              Painel de EVs e IVs em tempo real disponível para ROMs Portátil 32-bit (.gba).
            </p>
          </div>
        `;
      } else if (!this.romLoaded || party.length === 0) {
        container.innerHTML = `
          <div class="eviv-panel" data-testid="eviv-stats-panel">
            <p class="muted" style="text-align:center; padding:14px 6px;">
              ${
                this.romLoaded
                  ? 'Nenhum integrante detectado na equipe ainda. Assim que o grupo aparecer na RAM, os atributos EV/IV aparecerão aqui ao vivo.'
                  : 'Carregue sua ROM (.gba) para inspecionar EVs, IVs e Nature da equipe em tempo real.'
              }
            </p>
          </div>
        `;
      } else {
        const STAT_ROWS = [
          { key: 'hp',    label: 'HP',  statKey: 'maxHp' },
          { key: 'atk',   label: 'Atk', statKey: 'atk' },
          { key: 'def',   label: 'Def', statKey: 'def' },
          { key: 'spAtk', label: 'SpA', statKey: 'spAtk' },
          { key: 'spDef', label: 'SpD', statKey: 'spDef' },
          { key: 'spd',   label: 'Vel', statKey: 'spd' }
        ];
        const STAT_SHORT = { atk: 'Atk', def: 'Def', spAtk: 'SpA', spDef: 'SpD', spd: 'Vel' };

        const cardsHtml = party
          .map((mon) => {
            const evs = mon.evs || { hp: 0, atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0 };
            const ivs = mon.ivs || { hp: 0, atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0 };
            const stats = mon.stats || { maxHp: mon.maxHp || 0, atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0 };
            const evTotal = typeof mon.evTotal === 'number'
              ? mon.evTotal
              : evs.hp + evs.atk + evs.def + evs.spAtk + evs.spDef + evs.spd;
            const ivTotal = typeof mon.ivTotal === 'number'
              ? mon.ivTotal
              : ivs.hp + ivs.atk + ivs.def + ivs.spAtk + ivs.spDef + ivs.spd;
            const ivPct = Math.round((ivTotal / 186) * 100);
            const nat = mon.nature || { name: 'Hardy', up: null, down: null };
            const natHint = nat.up && nat.down
              ? `${nat.name} (+${STAT_SHORT[nat.up]}/-${STAT_SHORT[nat.down]})`
              : `${nat.name} (Neutra)`;
            const displayName = mon.nickname && mon.nickname.toUpperCase() !== (mon.speciesName || '').toUpperCase()
              ? `${mon.nickname} (${mon.speciesName})`
              : (mon.speciesName || `Entidade #${mon.speciesId}`);
            const spriteSrc = this.getSpriteUrl(mon.speciesId, mon.speciesName || '');

            const rowsHtml = STAT_ROWS.map((row) => {
              const iv = ivs[row.key] ?? 0;
              const ev = evs[row.key] ?? 0;
              const statVal = stats[row.statKey] ?? '—';
              const evPct = Math.min(100, Math.round((ev / 252) * 100));
              const ivClass = iv === 31 ? 'is-perfect' : iv >= 25 ? 'is-high' : iv <= 5 ? 'is-low' : '';
              const lblClass = nat.up === row.key ? 'is-up' : nat.down === row.key ? 'is-down' : '';
              return `
                <div class="eviv-stat-row">
                  <span class="eviv-stat-label ${lblClass}">${row.label}</span>
                  <span class="eviv-stat-val">${statVal}</span>
                  <span class="eviv-iv-pill ${ivClass}" title="IV ${row.label}: ${iv}/31">${iv}</span>
                  <div class="eviv-ev-bar" title="EV ${row.label}: ${ev}/252">
                    <div class="eviv-ev-fill" style="width:${evPct}%"></div>
                  </div>
                  <span class="eviv-ev-num">${ev}</span>
                </div>
              `;
            }).join('');

            return `
              <section class="eviv-mon-card">
                <div class="eviv-mon-head">
                  <img class="eviv-mon-sprite" src="${escapeHtml(spriteSrc)}" alt="${escapeHtml(mon.speciesName || '')}" loading="lazy" />
                  <div class="eviv-mon-title-col">
                    <span class="eviv-mon-name">${escapeHtml(displayName)}</span>
                    <div class="eviv-mon-sub">
                      <span>Lv.${mon.level || 1}</span>
                      <span class="eviv-nature-pill">${escapeHtml(natHint)}</span>
                    </div>
                  </div>
                </div>
                <div class="eviv-totals-row">
                  <span>IVs: <strong>${ivTotal}/186</strong> (${ivPct}%)</span>
                  <span>EVs: <strong>${evTotal}/510</strong></span>
                </div>
                <div class="eviv-stat-table">
                  <div class="eviv-stat-header">
                    <span>Stat</span>
                    <span style="text-align:right">Val</span>
                    <span style="text-align:center">IV</span>
                    <span>Barra EV</span>
                    <span style="text-align:right">EV</span>
                  </div>
                  ${rowsHtml}
                </div>
              </section>
            `;
          })
          .join('');

        container.innerHTML = `<div class="eviv-panel" data-testid="eviv-stats-panel">${cardsHtml}</div>`;
      }
    } else if (this.activeRightTab === 'rules') {
      const me = this.getMe();
      const isHost = Boolean(me?.isHost);
      const rand = normalizeRandomizerConfig(this.room.randomizer);

      container.innerHTML = `
        <div class="rules-panel">
          <p class="muted" style="margin-bottom:10px;">${
            isHost
              ? 'Como host da sala, você pode ajustar as regras em tempo real:'
              : 'Regras definidas pelo host da sala (somente leitura):'
          }</p>
          ${RULE_LABELS.map(
            (r) => `
              <label class="rule-toggle-card">
                <div class="rule-info">
                  <strong>${r.title}</strong>
                  <span class="muted">${isCoop && r.coopDesc ? r.coopDesc : r.desc}</span>
                </div>
                <input type="checkbox" data-live-rule="${r.key}" ${this.room.rules[r.key] ? 'checked' : ''} ${
                  isHost ? '' : 'disabled'
                } />
              </label>
            `
          ).join('')}

          <div class="randomizer-live-card">
            <div class="randomizer-live-head">
              <strong>Randomizer (${this.isNdsMode() ? 'Dual-Screen' : '32-bit'})</strong>
              <span class="randomizer-seed-tag">${rand.enabled ? escapeHtml(rand.seed || 'AUTO') : 'Desativado'}</span>
            </div>
            <div class="randomizer-live-grid">
              <label class="randomizer-live-toggle">
                <span>Ativar Randomizer</span>
                <input type="checkbox" data-live-rand="enabled" ${rand.enabled ? 'checked' : ''} ${isHost ? '' : 'disabled'} />
              </label>
              <label class="randomizer-live-toggle">
                <span>Encontros selvagens</span>
                <input type="checkbox" data-live-rand="wildEncounters" ${rand.wildEncounters ? 'checked' : ''} ${isHost ? '' : 'disabled'} />
              </label>
              <label class="randomizer-live-toggle">
                <span>Treinadores (NPCs)</span>
                <input type="checkbox" data-live-rand="trainers" ${rand.trainers ? 'checked' : ''} ${isHost ? '' : 'disabled'} />
              </label>
              <label class="randomizer-live-toggle">
                <span>Iniciais</span>
                <input type="checkbox" data-live-rand="starters" ${rand.starters ? 'checked' : ''} ${isHost ? '' : 'disabled'} />
              </label>
              <label class="randomizer-live-toggle">
                <span>Equilibrar força</span>
                <input type="checkbox" data-live-rand="powerScaled" ${rand.powerScaled ? 'checked' : ''} ${isHost ? '' : 'disabled'} />
              </label>
              <label class="randomizer-live-toggle">
                <span>Sem lendários</span>
                <input type="checkbox" data-live-rand="banLegendaries" ${rand.banLegendaries ? 'checked' : ''} ${isHost ? '' : 'disabled'} />
              </label>
            </div>
            <div class="randomizer-live-seed-row">
              <input id="live-rand-seed-input" type="text" value="${escapeHtml(rand.seed || '')}" placeholder="Seed (auto se vazio)" maxlength="24" autocomplete="off" ${isHost ? '' : 'disabled'} aria-label="Seed do Randomizer" />
              ${isHost ? '<button type="button" id="live-rand-seed-btn" class="btn-xs">Aplicar</button>' : ''}
            </div>
            <p class="randomizer-live-note">Ao alterar, o Randomizer é reaplicado automaticamente mantendo seu save.</p>
          </div>
        </div>
      `;

      if (isHost) {
        container.querySelectorAll('[data-live-rule]').forEach((chk) => {
          chk.addEventListener('change', () => {
            this.socket.send({
              type: 'UPDATE_RULES',
              rules: { [chk.dataset.liveRule]: chk.checked }
            });
          });
        });

        const sendLiveRandomizer = (patch = {}) => {
          const cur = normalizeRandomizerConfig(this.room?.randomizer);
          this.socket.send({
            type: 'UPDATE_RANDOMIZER',
            randomizer: { ...cur, ...patch }
          });
        };

        container.querySelectorAll('[data-live-rand]').forEach((chk) => {
          chk.addEventListener('change', () => {
            sendLiveRandomizer({ [chk.dataset.liveRand]: chk.checked });
          });
        });

        const seedInput = container.querySelector('#live-rand-seed-input');
        const seedBtn = container.querySelector('#live-rand-seed-btn');
        const applySeed = () => {
          if (!seedInput) return;
          sendLiveRandomizer({ seed: seedInput.value.trim() });
        };
        seedBtn?.addEventListener('click', applySeed);
        seedInput?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            applySeed();
          }
        });
      }
    } else if (this.activeRightTab === 'audit') {
      const sessionEntries = Array.isArray(this._sessionAuditLog) ? this._sessionAuditLog : [];
      container.innerHTML = sessionEntries.length
        ? `
        <div class="audit-feed">
          ${sessionEntries
            .map(
              (entry) => `
                <div class="audit-item audit-${escapeHtml(entry.severity.toLowerCase())}">
                  <span class="audit-time">${new Date(entry.timestamp).toLocaleTimeString('pt-BR')}</span>
                  <span class="audit-msg">${escapeHtml(entry.message)}</span>
                </div>
              `
            )
            .join('')}
        </div>
      `
        : `
        <div class="audit-feed">
          <div class="audit-empty">${escapeHtml(this.t('sessionHistoryEmpty'))}</div>
        </div>
      `;
    }
  }

  async applyUserPatchFile(file) {
    if (!file) return false;
    try {
      const isNds = this.isNdsMode();
      const baseBytes = isNds ? this.ndsBridge?._cleanRomBytes || this.ndsBridge?._rawRomBytes : this.bridge?.getCleanRomBytes?.();
      const baseFile = isNds ? this.ndsBridge?._lastRomFile : this.bridge?._lastRomFile;
      if (!baseBytes || !baseFile) {
        this.showToast('Carregue uma ROM local (.gba ou .nds) antes de aplicar um patch.', 'warning');
        return false;
      }

      const patchBytes = new Uint8Array(await file.arrayBuffer());
      const result = applyUniversalPatch(baseBytes, patchBytes, {
        fileName: file.name,
        verifySourceCrc: true
      });
      const patchedFile = new File([result.bytes], baseFile.name, { type: 'application/octet-stream' });

      if (isNds) {
        await this.ndsBridge.loadRomFile(patchedFile, null, result.bytes);
      } else {
        this.slNetBridge?.reset();
        const info = await this.bridge.loadRomFile(patchedFile, result.bytes, {
          cleanBaseBytes: result.bytes
        });
        info.fireRedCoopPatched = Boolean(this.bridge.isFireRedSlNet);
        this.onRomReady(info);
      }

      this.showToast(`Patch ${result.format.toUpperCase()} (${file.name}) aplicado localmente com sucesso!`, 'info');
      return true;
    } catch (err) {
      this.showToast(`Erro ao aplicar patch: ${err?.message || err}`, 'error');
      return false;
    }
  }

  _applyRomCatalogToWorldData(catalog, romTitle = 'ROM Local') {
    clearGen3CustomPack();
    clearRadarDataPack();
    this._routeNameMapCache?.clear?.();
    if (!catalog) return;

    const hasRoutes = catalog.routeNamesById && Object.keys(catalog.routeNamesById).length > 0;
    const hasSpecies = catalog.speciesNamesByNational && Object.keys(catalog.speciesNamesByNational).length > 0;
    if (hasRoutes || hasSpecies) {
      try {
        registerGen3CustomPack({
          name: romTitle,
          routes: catalog.routeNamesById || {},
          species: catalog.speciesNamesByNational || {}
        });
      } catch {}
    }

    const radarMaps = catalog.worldRadar?.maps;
    if (radarMaps && Object.keys(radarMaps).length > 0) {
      try {
        importRadarDataPack(catalog.worldRadar);
      } catch {}
    }
  }

  async loadGbaRomFromFile(file, { saveToCache = true, isAutoRestore = false } = {}) {
    if (!file) return false;
    try {
      this.monitor.resetTracking();
      let overrideBytes = null;
      let randResult = null;
      const randCfg = normalizeRandomizerConfig(this.room?.randomizer);
      const wantsRand = Boolean(randCfg.enabled && (randCfg.wildEncounters || randCfg.trainers || randCfg.starters));

      const rawBytes = new Uint8Array(await file.arrayBuffer());
      if (saveToCache) {
        const roomCode = this.room?.roomCode || this.room?.displayName || this.room?.id || '';
        saveCachedRom('gba', roomCode, file.name, rawBytes).catch(() => {});
      }

      let workBytes = rawBytes;
      const patchedCleanBytes = rawBytes;

      if (wantsRand) {
        if (!isQuetzalRom(workBytes, file.name)) {
          randResult = randomizeGbaRom(workBytes, randCfg);
          if (randResult.applied) {
            workBytes = randResult.romBytes;
            overrideBytes = workBytes;
          } else {
            console.warn('[GBA Randomizer] Não aplicado:', randResult.reason || 'motivo desconhecido');
          }
        } else {
          randResult = {
            applied: false,
            isQuetzal: true,
            gameName: 'ROM 32-bit Expandida',
            reason: 'Esta ROM já possui Randomizer interno próprio.'
          };
        }
      }
      if (this.bridge.linkCableActive || this._linkStartTimer) {
        this._stopPeerLinkCableLocal({ notifyServer: true, reloadSinglePlayer: false });
      }
      this.slNetBridge?.reset();
      const info = await this.bridge.loadRomFile(file, overrideBytes, {
        cleanBaseBytes: patchedCleanBytes
      });
      info.randomizerResult = randResult;
      info.fireRedCoopPatched = Boolean(this.bridge.isFireRedSlNet);
      if (isAutoRestore) {
        this.showToast(this.t('cachedRomLoadedToast', { name: file.name }), 'info');
      }
      this.onRomReady(info);
      return true;
    } catch (err) {
      if (!isAutoRestore) {
        this.showToast(
          err?.message || 'Não foi possível iniciar o emulador com esta ROM .gba.',
          'danger'
        );
      }
      return false;
    }
  }

  async loadNdsRomFromFile(file, { saveToCache = true, isAutoRestore = false } = {}) {
    if (!file) return false;
    const selectNdsRomBtn = document.getElementById('select-nds-rom-btn');
    if (selectNdsRomBtn) selectNdsRomBtn.disabled = true;
    try {
      if (saveToCache) {
        const rawBytes = new Uint8Array(await file.arrayBuffer());
        const roomCode = this.room?.roomCode || this.room?.displayName || this.room?.id || '';
        saveCachedRom('nds', roomCode, file.name, rawBytes).catch(() => {});
      }
      this.gen5Monitor.resetTracking();
      let randResult = null;
      const randCfg = normalizeRandomizerConfig(this.room?.randomizer);
      const shouldRandomize = Boolean(randCfg.enabled && (randCfg.wildEncounters || randCfg.trainers));
      const info = await this.ndsBridge.loadRomFile(file, null, null, {
        onRomBufferReady: shouldRandomize
          ? (romView) => {
              randResult = randomizeNdsRom(romView, randCfg, { inPlace: true });
              if (randResult) randResult.romBytes = null;
            }
          : undefined
      });
      info.randomizerResult = randResult;
      if (isAutoRestore) {
        this.showToast(this.t('cachedRomLoadedToast', { name: file.name }), 'info');
      }
      this.onNdsRomReady(info);
      return true;
    } catch (err) {
      this.updateNdsLoadingStatus('');
      if (!isAutoRestore) {
        this.showToast(
          err?.message || 'Não foi possível iniciar o emulador com esta ROM .nds.',
          'danger'
        );
      }
      return false;
    } finally {
      if (selectNdsRomBtn) selectNdsRomBtn.disabled = false;
    }
  }

  async _tryAutoRestoreCachedRom(consoleMode, roomCode = '') {
    const mode = consoleMode === 'nds' ? 'nds' : 'gba';
    const restoreKey = `${mode}:${roomCode || 'default'}`;
    if (this._autoRomRestoring || this._autoRomRestoreKey === restoreKey) return false;
    if (mode === 'nds' && (this.ndsRomLoaded || this.isStoryCoopGuest())) return false;
    if (mode === 'gba' && this.romLoaded) return false;

    this._autoRomRestoreKey = restoreKey;
    this._autoRomRestoring = true;
    try {
      const cached = await loadCachedRom(mode, roomCode);
      if (!cached || !cached.bytes || !cached.fileName) return false;
      // Verifica se o console/sala ainda é o mesmo antes de bootar
      const currentMode = this.isNdsMode() ? 'nds' : 'gba';
      if (currentMode !== mode) return false;
      if (mode === 'gba' && this.romLoaded) return false;
      if (mode === 'nds' && this.ndsRomLoaded) return false;

      const restoredFile = new File([cached.bytes], cached.fileName, {
        type: 'application/octet-stream',
        lastModified: cached.savedAt || Date.now()
      });
      if (mode === 'nds') {
        return await this.loadNdsRomFromFile(restoredFile, { saveToCache: false, isAutoRestore: true });
      }
      return await this.loadGbaRomFromFile(restoredFile, { saveToCache: false, isAutoRestore: true });
    } catch {
      return false;
    } finally {
      this._autoRomRestoring = false;
    }
  }

  showToast(message, variant = 'info') {
    const stack = document.getElementById('toast-stack');
    const toast = document.createElement('div');
    toast.className = `toast toast-${variant}`;
    toast.textContent = message;
    stack.appendChild(toast);
    setTimeout(() => toast.remove(), 5200);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.app = new SoulLinkApp();
});
