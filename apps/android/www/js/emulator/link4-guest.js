/**
 * Link4GuestController — Cliente ultrafino para convidados no Cabo Link 2-4 Jogadores.
 * Roda ZERO emuladores no dispositivo do convidado: recebe seu vídeo 240x160 + áudio estéreo isolado
 * via WebRTC P2P (com fallback automático por WebSocket), envia inputs via RTCDataChannel (ou WS)
 * e armazena automaticamente o arquivo .sav sincronizado pelo Host.
 */

import {
  DEFAULT_RTC_ICE_SERVERS,
  applyButtonToKeymask,
  base64ToUint8,
  encodeInputPacket,
  saveGuestSaveToStorage
} from './link4-protocol.js';

const GBA_WIDTH = 240;
const GBA_HEIGHT = 160;

export class Link4GuestController {
  constructor(options = {}) {
    this._iceServers = options.iceServers || DEFAULT_RTC_ICE_SERVERS;
    this.active = false;
    this.sessionId = '';
    this.roomId = '';
    this.romTitle = '';
    this.yourSlot = 2;
    this.hostPlayerId = '';
    this.transport = 'connecting'; // 'connecting' | 'webrtc' | 'ws'

    this._keymask = 0;
    this._seq = 0;
    this._canvas = null;
    this._ctx = null;
    this._videoEl = null;
    this._mediaStream = null;
    this._pc = null;
    this._dc = null;
    this._pendingIce = [];
    this._rafId = null;
    this._videoHasFrame = false;

    this._volume = 0.7;
    this._muted = false;
    this.lastSaveBase64 = '';
    this.lastSaveUpdatedAt = 0;

    this._onSendWs = null;
    this._onTransportChange = null;
    this._onSaveReceived = null;
  }

  start({
    sessionId,
    roomId = '',
    romTitle = '',
    yourSlot = 2,
    hostPlayerId = '',
    canvas = null,
    volume = 0.7,
    muted = false,
    onSendWs = null,
    onTransportChange = null,
    onSaveReceived = null
  }) {
    this.stop({ releaseKeys: false });

    this.active = true;
    this.sessionId = String(sessionId || '');
    this.roomId = String(roomId || '');
    this.romTitle = String(romTitle || '');
    this.yourSlot = Number(yourSlot) || 2;
    this.hostPlayerId = String(hostPlayerId || '');
    this.transport = 'connecting';
    this._keymask = 0;
    this._seq = 0;
    this._videoHasFrame = false;
    this._volume = Math.max(0, Math.min(1, Number(volume) || 0));
    this._muted = Boolean(muted);
    this._onSendWs = onSendWs;
    this._onTransportChange = onTransportChange;
    this._onSaveReceived = onSaveReceived;

    if (canvas) {
      canvas.width = GBA_WIDTH;
      canvas.height = GBA_HEIGHT;
      this._canvas = canvas;
      this._ctx = canvas.getContext('2d', { alpha: false });
      if (this._ctx) {
        this._ctx.imageSmoothingEnabled = false;
        this._ctx.fillStyle = '#090910';
        this._ctx.fillRect(0, 0, GBA_WIDTH, GBA_HEIGHT);
      }
    }

    this._setupVideoElement();
    this._startRenderLoop();
    this._onTransportChange?.(this.transport);
  }

  _setupVideoElement() {
    if (typeof document === 'undefined') return;
    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = this._muted;
    video.volume = this._volume;
    video.style.position = 'fixed';
    video.style.left = '-9999px';
    video.style.top = '-9999px';
    video.style.width = '1px';
    video.style.height = '1px';
    video.style.opacity = '0';
    video.style.pointerEvents = 'none';
    video.setAttribute('aria-hidden', 'true');
    document.body.appendChild(video);
    this._videoEl = video;
  }

  unlockAudio() {
    if (!this._videoEl) return;
    this._videoEl.muted = this._muted;
    this._videoEl.volume = this._volume;
    if (this._videoEl.paused && this._videoEl.srcObject) {
      this._videoEl.play().catch(() => {});
    }
  }

  setVolume(vol) {
    this._volume = Math.max(0, Math.min(1, Number(vol) || 0));
    if (this._videoEl) {
      this._videoEl.volume = this._volume;
    }
  }

  setMuted(muted) {
    this._muted = Boolean(muted);
    if (this._videoEl) {
      this._videoEl.muted = this._muted;
    }
  }

  async handleRtcOffer(fromPlayerId, sdp) {
    if (!this.active || !sdp || typeof RTCPeerConnection === 'undefined') return;
    if (this.hostPlayerId && fromPlayerId && fromPlayerId !== this.hostPlayerId) return;

    this._closePeerConnection();

    try {
      const pc = new RTCPeerConnection({ iceServers: this._iceServers });
      this._pc = pc;
      this._mediaStream = typeof MediaStream !== 'undefined' ? new MediaStream() : null;

      pc.ontrack = (ev) => {
        if (!this.active) return;
        const stream = ev.streams?.[0] || this._mediaStream;
        if (stream && ev.track && !stream.getTracks().includes(ev.track)) {
          stream.addTrack(ev.track);
        }
        if (this._videoEl && stream) {
          if (this._videoEl.srcObject !== stream) {
            this._videoEl.srcObject = stream;
          }
          this._videoEl.play().catch(() => {
            // Se bloqueado por política de autoplay com áudio, inicia mudo e libera no próximo clique/tecla
            if (this._videoEl && !this._muted) {
              this._videoEl.muted = true;
              this._videoEl.play().catch(() => {});
            }
          });
        }
      };

      pc.ondatachannel = (ev) => {
        const dc = ev.channel;
        if (!dc) return;
        dc.binaryType = 'arraybuffer';
        this._dc = dc;
        dc.onopen = () => {
          if (!this.active) return;
          this._setTransport('webrtc');
          this._flushKeymask();
        };
        dc.onclose = () => {
          if (!this.active) return;
          this._dc = null;
          if (this.transport === 'webrtc') {
            this._setTransport('ws');
          }
        };
      };

      pc.onicecandidate = (ev) => {
        if (!this.active || !ev.candidate) return;
        this._sendWs({
          type: 'LINK4_RTC_ICE',
          toPlayerId: this.hostPlayerId || fromPlayerId,
          candidate: ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate
        });
      };

      pc.onconnectionstatechange = () => {
        if (!this.active) return;
        const st = pc.connectionState;
        if (st === 'connected') {
          this._setTransport('webrtc');
        } else if (st === 'disconnected' || st === 'failed' || st === 'closed') {
          this._setTransport('ws');
        }
      };

      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      const queued = this._pendingIce.splice(0, this._pendingIce.length);
      for (const cand of queued) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(cand));
        } catch {}
      }

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      if (!this.active) return;
      this._sendWs({
        type: 'LINK4_RTC_ANSWER',
        toPlayerId: this.hostPlayerId || fromPlayerId,
        sdp: pc.localDescription
      });
    } catch {
      this._setTransport('ws');
    }
  }

  async handleRtcIce(fromPlayerId, candidate) {
    if (!this.active || !candidate) return;
    if (this.hostPlayerId && fromPlayerId && fromPlayerId !== this.hostPlayerId) return;
    if (!this._pc || !this._pc.remoteDescription) {
      this._pendingIce.push(candidate);
      return;
    }
    try {
      await this._pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {}
  }

  handleFallbackFrame(dataUrl) {
    if (!this.active || !this._ctx || !dataUrl) return;
    // Se vídeo WebRTC já está fluindo, ignora frames de fallback WS
    if (this._videoHasFrame && this.transport === 'webrtc') return;
    if (this.transport === 'connecting') {
      this._setTransport('ws');
    }
    if (typeof Image === 'undefined') return;
    const img = new Image();
    img.onload = () => {
      if (!this.active || !this._ctx) return;
      if (this._videoHasFrame && this.transport === 'webrtc') return;
      this._ctx.imageSmoothingEnabled = false;
      this._ctx.drawImage(img, 0, 0, GBA_WIDTH, GBA_HEIGHT);
    };
    img.src = dataUrl;
  }

  handleLocalButton(btnId, state) {
    if (!this.active) return;
    this.unlockAudio();
    const nextMask = applyButtonToKeymask(this._keymask, btnId, state);
    if (nextMask === this._keymask) return;
    this._keymask = nextMask;
    this._flushKeymask();
  }

  releaseAllButtons() {
    if (this._keymask === 0) return;
    this._keymask = 0;
    if (this.active) {
      this._flushKeymask();
    }
  }

  _flushKeymask() {
    this._seq = (this._seq + 1) & 0xffff;
    if (this._dc && this._dc.readyState === 'open') {
      try {
        this._dc.send(encodeInputPacket(this._keymask, this._seq));
        return;
      } catch {}
    }
    this._sendWs({
      type: 'LINK4_GUEST_INPUT',
      keymask: this._keymask,
      seq: this._seq
    });
  }

  handleSaveReceived(saveBase64) {
    if (!saveBase64 || typeof saveBase64 !== 'string') return false;
    this.lastSaveBase64 = saveBase64;
    this.lastSaveUpdatedAt = Date.now();
    saveGuestSaveToStorage(this.roomId, this.romTitle, saveBase64);
    this._onSaveReceived?.({
      saveBase64,
      updatedAt: this.lastSaveUpdatedAt
    });
    return true;
  }

  exportSaveFile(filenamePrefix = '') {
    if (!this.lastSaveBase64) return false;
    const bytes = base64ToUint8(this.lastSaveBase64);
    if (!bytes || !bytes.length) return false;
    const baseName = (filenamePrefix || this.romTitle || `quetzal_p${this.yourSlot}`)
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/\.sav$/i, '');
    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName}_p${this.yourSlot}.sav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }

  _startRenderLoop() {
    if (typeof requestAnimationFrame !== 'function') return;
    const draw = () => {
      if (!this.active) return;
      if (this._videoEl && this._ctx && this._videoEl.readyState >= 2 && this._videoEl.videoWidth > 0) {
        this._videoHasFrame = true;
        this._ctx.imageSmoothingEnabled = false;
        this._ctx.drawImage(this._videoEl, 0, 0, GBA_WIDTH, GBA_HEIGHT);
      }
      this._rafId = requestAnimationFrame(draw);
    };
    this._rafId = requestAnimationFrame(draw);
  }

  _setTransport(next) {
    if (this.transport === next) return;
    this.transport = next;
    this._onTransportChange?.(next);
  }

  _closePeerConnection() {
    try {
      this._dc?.close();
    } catch {}
    this._dc = null;
    try {
      this._pc?.close();
    } catch {}
    this._pc = null;
    this._pendingIce = [];
  }

  _sendWs(payload) {
    try {
      this._onSendWs?.(payload);
    } catch {}
  }

  stop({ releaseKeys = true } = {}) {
    if (releaseKeys && this.active && this._keymask !== 0) {
      this._keymask = 0;
      this._flushKeymask();
    }

    this.active = false;
    this._videoHasFrame = false;

    if (this._rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }

    this._closePeerConnection();

    if (this._videoEl) {
      try {
        this._videoEl.pause();
        this._videoEl.srcObject = null;
        this._videoEl.remove();
      } catch {}
      this._videoEl = null;
    }
    this._mediaStream = null;
    this.sessionId = '';
    this.transport = 'connecting';
  }
}
