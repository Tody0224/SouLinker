/**
 * Link4HostController — Executa de 2 a 4 cores mGBA 0.11.0 ligados por Cabo Link lockstep
 * em uma única instância WebAssembly no navegador do Host, transmitindo vídeo (240x160@60fps)
 * e áudio estéreo isolado para cada convidado via WebRTC P2P (com fallback automático por WebSocket).
 */

import {
  DEFAULT_RTC_ICE_SERVERS,
  GBA_KEY_MASK_ALL,
  applyButtonToKeymask,
  base64ToUint8,
  decodeInputPacket,
  isSeqNewerOrEqual,
  uint8ToBase64
} from './link4-protocol.js';

const GBA_WIDTH = 240;
const GBA_HEIGHT = 160;
const GBA_FRAME_MS = 1000 / 59.7275;
const WS_FALLBACK_INTERVAL_MS = 50; // ~20 fps no fallback WebSocket
const SAVE_SYNC_INTERVAL_MS = 15000;
const AUDIO_READ_MAX_FRAMES = 2048;

function fnv1aHash(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export class Link4HostController {
  constructor(options = {}) {
    this._moduleFactory = options.moduleFactory || null;
    this._iceServers = options.iceServers || DEFAULT_RTC_ICE_SERVERS;
    this._module = null;
    this.active = false;
    this.sessionId = '';
    this.romTitle = '';
    this.playerCount = 0;
    this.frameCount = 0;

    this._slots = []; // [{ slot, slotIdx, playerId, playerName, isHost, detached, keymask, lastSeq, ... }]
    this._slotByPlayerId = new Map();
    this._hostCanvas = null;
    this._hostCtx = null;
    this._hostImageData = null;

    this._audioCtx = null;
    this._hostGain = null;
    this._audioReady = false;
    this._volume = 0.7;
    this._muted = false;

    this._rafId = null;
    this._bgIntervalId = null;
    this._saveSyncTimer = null;
    this._lastTickMs = 0;
    this._accumMs = 0;
    this._lastWsFrameAt = 0;
    this._webpSupported = null;

    this._onSendWs = null;
    this._onHostSave = null;
    this._onGuestStatusChange = null;
    this._onError = null;
  }

  async _loadModule() {
    if (this._moduleFactory) {
      return await this._moduleFactory();
    }
    const mod = await import('/vendor/mgba/mgba-link4.js');
    const createMgbaLink4 = mod.default || mod;
    return await createMgbaLink4({
      locateFile: (path) => `/vendor/mgba/${path}`
    });
  }

  _checkWebpSupport(canvas) {
    if (this._webpSupported !== null) return this._webpSupported;
    try {
      const probe = canvas.toDataURL('image/webp', 0.5);
      this._webpSupported = typeof probe === 'string' && probe.startsWith('data:image/webp');
    } catch {
      this._webpSupported = false;
    }
    return this._webpSupported;
  }

  async _initAudio(sampleRate) {
    if (typeof window === 'undefined') return false;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;

    try {
      this._audioCtx = new AudioCtx({ latencyHint: 'interactive' });
      if (!this._audioCtx.audioWorklet) return false;
      await this._audioCtx.audioWorklet.addModule('/js/emulator/link4-audio-worklet.js');

      this._hostGain = this._audioCtx.createGain();
      this._hostGain.gain.value = this._muted ? 0 : this._volume;
      this._hostGain.connect(this._audioCtx.destination);
      this._audioReady = true;

      for (const entry of this._slots) {
        const node = new AudioWorkletNode(this._audioCtx, 'link4-audio-processor', {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          processorOptions: { sourceSampleRate: sampleRate || 32768 }
        });
        entry.audioNode = node;
        if (entry.isHost) {
          node.connect(this._hostGain);
        } else {
          const mediaDest = this._audioCtx.createMediaStreamDestination();
          node.connect(mediaDest);
          entry.audioDest = mediaDest;
        }
      }
      return true;
    } catch {
      this._audioReady = false;
      return false;
    }
  }

  resumeAudio() {
    if (this._audioCtx && this._audioCtx.state === 'suspended') {
      this._audioCtx.resume().catch(() => {});
    }
  }

  setVolume(vol) {
    this._volume = Math.max(0, Math.min(1, Number(vol) || 0));
    if (this._hostGain) {
      this._hostGain.gain.value = this._muted ? 0 : this._volume;
    }
  }

  setMuted(muted) {
    this._muted = Boolean(muted);
    if (this._hostGain) {
      this._hostGain.gain.value = this._muted ? 0 : this._volume;
    }
  }

  async start({
    sessionId,
    romTitle = '',
    romBytes,
    slots = [],
    canvas = null,
    volume = 0.7,
    muted = false,
    onSendWs = null,
    onHostSave = null,
    onGuestStatusChange = null,
    onError = null
  }) {
    this.stop({ exportFinalSaves: false });

    if (!(romBytes instanceof Uint8Array) || romBytes.length < 0x100) {
      throw new Error('ROM GBA inválida para iniciar o Cabo Link 4P.');
    }
    if (!Array.isArray(slots) || slots.length < 2 || slots.length > 4) {
      throw new Error('O Cabo Link 4P requer entre 2 e 4 jogadores.');
    }

    this.sessionId = String(sessionId || '');
    this.romTitle = String(romTitle || '');
    this.playerCount = slots.length;
    this.frameCount = 0;
    this._volume = Math.max(0, Math.min(1, Number(volume) || 0));
    this._muted = Boolean(muted);
    this._onSendWs = onSendWs;
    this._onHostSave = onHostSave;
    this._onGuestStatusChange = onGuestStatusChange;
    this._onError = onError;

    const mod = await this._loadModule();
    this._module = mod;

    const initOk = mod._sl4_init(slots.length);
    if (!initOk) {
      throw new Error('Falha ao inicializar o coordenador lockstep mGBA 4-Core.');
    }

    // Aloca ROM uma única vez no heap WASM e carrega em todos os slots
    const romPtr = mod._malloc(romBytes.length);
    if (!romPtr) {
      mod._sl4_destroy();
      throw new Error('Memória WebAssembly insuficiente para carregar a ROM.');
    }
    mod.HEAPU8.set(romBytes, romPtr);

    try {
      this._slots = [];
      this._slotByPlayerId.clear();

      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        const savBytes =
          s.saveBytes instanceof Uint8Array
            ? s.saveBytes
            : typeof s.saveBase64 === 'string' && s.saveBase64
              ? base64ToUint8(s.saveBase64)
              : null;

        let savPtr = 0;
        let savLen = 0;
        if (savBytes && savBytes.length > 0) {
          savPtr = mod._malloc(savBytes.length);
          if (savPtr) {
            mod.HEAPU8.set(savBytes, savPtr);
            savLen = savBytes.length;
          }
        }

        const loaded = mod._sl4_load_slot(i, romPtr, romBytes.length, savPtr, savLen);
        if (savPtr) mod._free(savPtr);

        if (!loaded) {
          throw new Error(`Falha ao carregar slot P${i + 1} no emulador 4-Core.`);
        }

        const entry = {
          slot: Number(s.slot) || i + 1,
          slotIdx: i,
          playerId: String(s.playerId || `p${i + 1}`),
          playerName: String(s.playerName || `Jogador ${i + 1}`),
          isHost: Boolean(s.isHost || i === 0),
          detached: false,
          keymask: 0,
          lastSeq: -1,
          lastSaveHash: null,
          transport: i === 0 ? 'local' : 'ws',
          canvas: null,
          ctx: null,
          imageData: null,
          audioNode: null,
          audioDest: null,
          pc: null,
          dc: null,
          pendingIce: []
        };

        this._slots.push(entry);
        this._slotByPlayerId.set(entry.playerId, entry);
      }
    } catch (err) {
      mod._free(romPtr);
      mod._sl4_destroy();
      this._module = null;
      this._slots = [];
      this._slotByPlayerId.clear();
      throw err;
    }

    mod._free(romPtr);

    // Configura canvas local (Slot 0) e offscreen canvases dos convidados (Slots 1..N-1)
    if (canvas) {
      canvas.width = GBA_WIDTH;
      canvas.height = GBA_HEIGHT;
      this._hostCanvas = canvas;
      this._hostCtx = canvas.getContext('2d', { alpha: false });
      if (this._hostCtx) {
        this._hostCtx.imageSmoothingEnabled = false;
        this._hostImageData = this._hostCtx.createImageData(GBA_WIDTH, GBA_HEIGHT);
      }
      this._slots[0].canvas = canvas;
      this._slots[0].ctx = this._hostCtx;
      this._slots[0].imageData = this._hostImageData;
    }

    if (typeof document !== 'undefined') {
      for (let i = 1; i < this._slots.length; i++) {
        const entry = this._slots[i];
        const off = document.createElement('canvas');
        off.width = GBA_WIDTH;
        off.height = GBA_HEIGHT;
        const ctx = off.getContext('2d', { alpha: false });
        if (ctx) {
          ctx.imageSmoothingEnabled = false;
          entry.canvas = off;
          entry.ctx = ctx;
          entry.imageData = ctx.createImageData(GBA_WIDTH, GBA_HEIGHT);
        }
      }
    }

    const coreSampleRate = mod._sl4_get_audio_sample_rate(0) || 32768;
    await this._initAudio(coreSampleRate);

    this.active = true;

    // Inicia negociação WebRTC P2P com cada convidado
    for (let i = 1; i < this._slots.length; i++) {
      this._setupGuestPeerConnection(this._slots[i]);
    }

    // Inicia loop principal 59.73 Hz + sincronização periódica de saves
    this._lastTickMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this._accumMs = 0;
    this._startLoop();

    this._saveSyncTimer = setInterval(() => {
      if (this.active) this.syncAllSaves({ force: false });
    }, SAVE_SYNC_INTERVAL_MS);

    return {
      sessionId: this.sessionId,
      attachedCount: mod._sl4_get_attached_count(),
      slots: this.getSlotsStatus()
    };
  }

  async _setupGuestPeerConnection(entry) {
    if (typeof RTCPeerConnection === 'undefined' || !entry || entry.isHost || entry.detached) {
      return;
    }

    try {
      const pc = new RTCPeerConnection({ iceServers: this._iceServers });
      entry.pc = pc;
      entry.pendingIce = [];

      // Trilha de vídeo 240x160@60fps do offscreen canvas deste slot
      if (entry.canvas && typeof entry.canvas.captureStream === 'function') {
        const videoStream = entry.canvas.captureStream(60);
        const videoTrack = videoStream.getVideoTracks()[0];
        if (videoTrack) {
          try {
            videoTrack.contentHint = 'detail';
          } catch {}
          const sender = pc.addTrack(videoTrack, videoStream);
          this._tuneVideoSenderBitrate(sender);
        }
      }

      // Trilha de áudio estéreo isolado deste slot
      if (entry.audioDest && entry.audioDest.stream) {
        const audioTrack = entry.audioDest.stream.getAudioTracks()[0];
        if (audioTrack) {
          pc.addTrack(audioTrack, entry.audioDest.stream);
        }
      }

      // Canal de dados de baixa latência para inputs do convidado
      const dc = pc.createDataChannel('link4-input', {
        ordered: false,
        maxRetransmits: 0
      });
      dc.binaryType = 'arraybuffer';
      entry.dc = dc;

      dc.onmessage = (ev) => {
        const decoded = decodeInputPacket(ev.data);
        if (decoded) {
          this.handleRemoteInput(entry.playerId, decoded.keymask, decoded.seq);
        }
      };

      dc.onopen = () => {
        if (!this.active || entry.detached) return;
        if (entry.pc?.connectionState === 'connected' || entry.pc?.iceConnectionState === 'connected') {
          this._setGuestTransport(entry, 'webrtc');
        }
      };

      pc.onicecandidate = (ev) => {
        if (!this.active || entry.detached || !ev.candidate) return;
        this._sendWs({
          type: 'LINK4_RTC_ICE',
          toPlayerId: entry.playerId,
          candidate: ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate
        });
      };

      pc.onconnectionstatechange = () => {
        if (!this.active || entry.detached) return;
        const st = pc.connectionState;
        if (st === 'connected') {
          this._setGuestTransport(entry, 'webrtc');
        } else if (st === 'disconnected' || st === 'failed' || st === 'closed') {
          this._setGuestTransport(entry, 'ws');
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (!this.active || entry.detached) return;
        const st = pc.iceConnectionState;
        if (st === 'connected' || st === 'completed') {
          this._setGuestTransport(entry, 'webrtc');
        } else if (st === 'disconnected' || st === 'failed' || st === 'closed') {
          this._setGuestTransport(entry, 'ws');
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      if (!this.active || entry.detached) return;
      this._sendWs({
        type: 'LINK4_RTC_OFFER',
        toPlayerId: entry.playerId,
        sdp: pc.localDescription
      });
    } catch {
      this._setGuestTransport(entry, 'ws');
    }
  }

  _tuneVideoSenderBitrate(sender) {
    if (!sender || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
      return;
    }
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = 650_000;
      params.encodings[0].maxFramerate = 60;
      sender.setParameters(params).catch(() => {});
    } catch {}
  }

  _setGuestTransport(entry, transport) {
    if (!entry || entry.transport === transport) return;
    entry.transport = transport;
    this._onGuestStatusChange?.(this.getSlotsStatus());
  }

  async handleRtcAnswer(fromPlayerId, sdp) {
    const entry = this._slotByPlayerId.get(fromPlayerId);
    if (!this.active || !entry || entry.detached || !entry.pc || !sdp) return;
    try {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      const queued = entry.pendingIce.splice(0, entry.pendingIce.length);
      for (const cand of queued) {
        try {
          await entry.pc.addIceCandidate(new RTCIceCandidate(cand));
        } catch {}
      }
    } catch {}
  }

  async handleRtcIce(fromPlayerId, candidate) {
    const entry = this._slotByPlayerId.get(fromPlayerId);
    if (!this.active || !entry || entry.detached || !entry.pc || !candidate) return;
    if (!entry.pc.remoteDescription) {
      entry.pendingIce.push(candidate);
      return;
    }
    try {
      await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {}
  }

  handleLocalButton(btnId, state) {
    if (!this.active || !this._slots[0]) return;
    this.resumeAudio();
    this._slots[0].keymask = applyButtonToKeymask(this._slots[0].keymask, btnId, state);
  }

  releaseLocalButtons() {
    if (this._slots[0]) {
      this._slots[0].keymask = 0;
    }
  }

  handleRemoteInput(fromPlayerId, keymask, seq = 0) {
    const entry = this._slotByPlayerId.get(fromPlayerId);
    if (!this.active || !entry || entry.detached || entry.isHost) return;
    const s = Number(seq) & 0xffff;
    if (!isSeqNewerOrEqual(s, entry.lastSeq)) return;
    entry.lastSeq = s;
    entry.keymask = (Number(keymask) || 0) & GBA_KEY_MASK_ALL;
  }

  stepFrame() {
    if (!this.active || !this._module) return;
    const mod = this._module;

    for (let i = 0; i < this._slots.length; i++) {
      const entry = this._slots[i];
      if (entry.detached) continue;
      mod._sl4_set_keys(entry.slotIdx, entry.keymask);
    }

    mod._sl4_run_frame();
    this.frameCount++;

    const heapU8 = mod.HEAPU8;
    const heap16 = mod.HEAP16;
    const fbBytes = GBA_WIDTH * GBA_HEIGHT * 4;

    for (let i = 0; i < this._slots.length; i++) {
      const entry = this._slots[i];
      if (entry.detached) continue;

      if (entry.ctx && entry.imageData) {
        const fbPtr = mod._sl4_get_framebuffer_ptr(entry.slotIdx);
        if (fbPtr) {
          entry.imageData.data.set(heapU8.subarray(fbPtr, fbPtr + fbBytes));
          entry.ctx.putImageData(entry.imageData, 0, 0);
        }
      }

      if (this._audioReady && entry.audioNode) {
        const frames = mod._sl4_read_audio(entry.slotIdx, AUDIO_READ_MAX_FRAMES);
        if (frames > 0) {
          const audioPtr = mod._sl4_get_audio_buf_ptr(entry.slotIdx);
          const startIdx = audioPtr >> 1;
          const samples = new Int16Array(frames * 2);
          samples.set(heap16.subarray(startIdx, startIdx + frames * 2));
          entry.audioNode.port.postMessage(samples, [samples.buffer]);
        }
      }
    }
  }

  _sendFallbackFramesIfNeeded(nowMs) {
    if (nowMs - this._lastWsFrameAt < WS_FALLBACK_INTERVAL_MS) return;
    let sentAny = false;
    for (let i = 1; i < this._slots.length; i++) {
      const entry = this._slots[i];
      if (entry.detached || entry.transport === 'webrtc' || !entry.canvas) continue;
      const mime = this._checkWebpSupport(entry.canvas) ? 'image/webp' : 'image/jpeg';
      let dataUrl = '';
      try {
        dataUrl = entry.canvas.toDataURL(mime, 0.72);
      } catch {
        continue;
      }
      if (dataUrl) {
        this._sendWs({
          type: 'LINK4_WS_FRAME',
          toPlayerId: entry.playerId,
          frame: dataUrl
        });
        sentAny = true;
      }
    }
    if (sentAny) {
      this._lastWsFrameAt = nowMs;
    }
  }

  _startLoop() {
    if (typeof requestAnimationFrame !== 'function') return;

    const tick = (nowMs) => {
      if (!this.active) return;
      const delta = Math.min(60, Math.max(0, nowMs - this._lastTickMs));
      this._lastTickMs = nowMs;
      this._accumMs += delta;

      let steps = 0;
      while (this._accumMs >= GBA_FRAME_MS && steps < 2) {
        this.stepFrame();
        this._accumMs -= GBA_FRAME_MS;
        steps++;
      }

      if (steps > 0) {
        this._sendFallbackFramesIfNeeded(nowMs);
      }

      this._rafId = requestAnimationFrame(tick);
    };

    this._rafId = requestAnimationFrame(tick);

    // Fallback leve quando a aba do Host perde foco (browsers pausam rAF em background)
    if (typeof document !== 'undefined') {
      this._bgIntervalId = setInterval(() => {
        if (!this.active || !document.hidden) return;
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this._lastTickMs = nowMs;
        this.stepFrame();
        this._sendFallbackFramesIfNeeded(nowMs);
      }, 34);
    }
  }

  exportSlotSave(slotIdx) {
    if (!this._module) return null;
    const len = this._module._sl4_export_save(slotIdx);
    if (!len || len <= 0) return null;
    const ptr = this._module._sl4_get_save_buf_ptr(slotIdx);
    if (!ptr) return null;
    return new Uint8Array(this._module.HEAPU8.subarray(ptr, ptr + len));
  }

  syncAllSaves({ force = false } = {}) {
    if (!this._module) return;
    for (let i = 0; i < this._slots.length; i++) {
      const entry = this._slots[i];
      if (entry.detached) continue;
      const bytes = this.exportSlotSave(entry.slotIdx);
      if (!bytes || bytes.length === 0) continue;
      const hash = fnv1aHash(bytes);
      if (!force && entry.lastSaveHash === hash) continue;
      entry.lastSaveHash = hash;

      if (entry.isHost) {
        this._onHostSave?.(bytes);
      } else {
        this._sendWs({
          type: 'LINK4_SAVE_SYNC',
          toPlayerId: entry.playerId,
          saveBase64: uint8ToBase64(bytes)
        });
      }
    }
  }

  detachGuest(playerId) {
    const entry = this._slotByPlayerId.get(playerId);
    if (!entry || entry.isHost || entry.detached) return false;

    // Exporta último save antes de desconectar o slot do lockstep
    if (this._module) {
      const bytes = this.exportSlotSave(entry.slotIdx);
      if (bytes && bytes.length > 0) {
        this._sendWs({
          type: 'LINK4_SAVE_SYNC',
          toPlayerId: entry.playerId,
          saveBase64: uint8ToBase64(bytes)
        });
      }
      this._module._sl4_detach_slot(entry.slotIdx);
    }

    entry.detached = true;
    entry.keymask = 0;
    entry.transport = 'disconnected';
    this._cleanupGuestMedia(entry);
    this._onGuestStatusChange?.(this.getSlotsStatus());
    return true;
  }

  _cleanupGuestMedia(entry) {
    try {
      entry.dc?.close();
    } catch {}
    entry.dc = null;
    try {
      entry.pc?.close();
    } catch {}
    entry.pc = null;
    try {
      entry.audioNode?.disconnect();
    } catch {}
    entry.audioNode = null;
    entry.audioDest = null;
    entry.pendingIce = [];
  }

  /**
   * Lê bytes diretos da EWRAM (0x02000000) ou IWRAM (0x03000000) do Slot 0 (Host)
   * para manter o monitoramento Soul Link funcionando durante o Cabo Link 4P.
   */
  readMemoryBytes(gbaAddress, length) {
    if (!this.active || !this._module || length <= 0) return null;
    const addr = gbaAddress >>> 0;
    const heap = this._module.HEAPU8;
    if (addr >= 0x02000000 && addr + length <= 0x02040000) {
      const base = this._module._sl4_get_ewram_ptr(0);
      if (!base) return null;
      const off = addr - 0x02000000;
      return new Uint8Array(heap.subarray(base + off, base + off + length));
    }
    if (addr >= 0x03000000 && addr + length <= 0x03008000) {
      const base = this._module._sl4_get_iwram_ptr(0);
      if (!base) return null;
      const off = addr - 0x03000000;
      return new Uint8Array(heap.subarray(base + off, base + off + length));
    }
    return null;
  }

  getSlotsStatus() {
    return this._slots.map((s) => ({
      slot: s.slot,
      playerId: s.playerId,
      playerName: s.playerName,
      isHost: s.isHost,
      detached: s.detached,
      transport: s.transport
    }));
  }

  _sendWs(payload) {
    try {
      this._onSendWs?.(payload);
    } catch {}
  }

  stop({ exportFinalSaves = true } = {}) {
    if (this._rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    if (this._bgIntervalId) {
      clearInterval(this._bgIntervalId);
      this._bgIntervalId = null;
    }
    if (this._saveSyncTimer) {
      clearInterval(this._saveSyncTimer);
      this._saveSyncTimer = null;
    }

    if (exportFinalSaves && this.active && this._module) {
      try {
        this.syncAllSaves({ force: true });
      } catch {}
    }

    this.active = false;

    for (const entry of this._slots) {
      this._cleanupGuestMedia(entry);
    }
    this._slots = [];
    this._slotByPlayerId.clear();

    if (this._audioCtx) {
      try {
        this._audioCtx.close();
      } catch {}
      this._audioCtx = null;
      this._hostGain = null;
      this._audioReady = false;
    }

    if (this._module) {
      try {
        this._module._sl4_destroy();
      } catch {}
      this._module = null;
    }

    this.sessionId = '';
    this.playerCount = 0;
  }
}
