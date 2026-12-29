/**
 * Controlador puro de sincronização do Cabo Link (lockstep por frame + ajuste fino de FPS).
 * Não depende de DOM nem de mGBA — usado pelos dois navegadores para aplicar
 * entradas locais e remotas no mesmo frame lógico sem transmitir vídeo/tela.
 */

export const LINK_BASE_FPS = 60;
export const DEFAULT_LINK_INPUT_DELAY_FRAMES = 8;
export const LINK_FRAME_SYNC_INTERVAL = 15;
export const MIN_FPS_CHANGE_COOLDOWN_FRAMES = 45;
export const MAX_LINK_LEAD_FRAMES = 14;
export const LINK_CATCHUP_RESUME_FRAMES = 6;
export const LINK_CATCHUP_TIMEOUT_MS = 1500;

export const ALLOWED_LINK_BUTTONS = new Set([
  'Up',
  'Down',
  'Left',
  'Right',
  'A',
  'B',
  'L',
  'R',
  'Start',
  'Select'
]);

/**
 * Calcula o FPS alvo para manter os dois navegadores alinhados sem travar nem dessincronizar.
 * diff = localFrame - remoteFrame
 *   > 0: local está adiantado → desacelera suavemente
 *   < 0: local está atrasado  → acelera suavemente
 */
export function computeLinkPacingFps(localFrame, remoteFrame) {
  if (!Number.isFinite(localFrame) || !Number.isFinite(remoteFrame)) {
    return LINK_BASE_FPS;
  }
  const diff = localFrame - remoteFrame;
  if (Math.abs(diff) <= 4) return LINK_BASE_FPS;
  if (diff > 40) return 36;
  if (diff > 20) return 48;
  if (diff > 10) return 54;
  if (diff > 4) return 58;
  if (diff < -40) return 84;
  if (diff < -20) return 72;
  if (diff < -10) return 66;
  return 62;
}

export class LinkCableSyncController {
  constructor({
    localSlot = 1,
    inputDelayFrames = DEFAULT_LINK_INPUT_DELAY_FRAMES,
    catchupTimeoutMs = LINK_CATCHUP_TIMEOUT_MS,
    applyButton = () => {},
    sendInput = () => {},
    sendFrameSync = () => {},
    setTargetFps = () => {},
    onPauseForCatchup = () => {},
    onResumeFromCatchup = () => {},
    onCatchupChange = () => {},
    onLateInput = () => {}
  } = {}) {
    this.localSlot = localSlot === 2 ? 2 : 1;
    this.remoteSlot = this.localSlot === 1 ? 2 : 1;
    this.inputDelayFrames = Math.max(0, Math.min(20, Math.floor(Number(inputDelayFrames) || 0)));
    this.catchupTimeoutMs = Math.max(250, Math.floor(Number(catchupTimeoutMs) || LINK_CATCHUP_TIMEOUT_MS));
    this.applyButton = applyButton;
    this.sendInput = sendInput;
    this.sendFrameSync = sendFrameSync;
    this.setTargetFps = setTargetFps;
    this.onPauseForCatchup = onPauseForCatchup;
    this.onResumeFromCatchup = onResumeFromCatchup;
    this.onCatchupChange = onCatchupChange;
    this.onLateInput = onLateInput;

    this.active = false;
    this.sessionId = '';
    this.rawCallbackCount = 0;
    this.frame = 0;
    this.lastRemoteFrame = null;
    this.currentTargetFps = LINK_BASE_FPS;
    this._lastFpsChangeFrame = -Infinity;
    this._seq = 0;
    this._pendingEvents = [];
    this._localHeld = new Set();
    this._remoteHeld = new Set();
    this.waitingForPartner = false;
    this._catchupTimer = null;
    this.lateInputCount = 0;
    this.lastLateDiff = 0;
  }

  start(sessionId, { localSlot = this.localSlot, inputDelayFrames = this.inputDelayFrames } = {}) {
    this.reset({ releaseHeld: false });
    this.localSlot = localSlot === 2 ? 2 : 1;
    this.remoteSlot = this.localSlot === 1 ? 2 : 1;
    this.inputDelayFrames = Math.max(0, Math.min(20, Math.floor(Number(inputDelayFrames) || 0)));
    this.sessionId = String(sessionId || '');
    this.active = true;
    this.currentTargetFps = LINK_BASE_FPS;
    this._lastFpsChangeFrame = -Infinity;
    this.setTargetFps(LINK_BASE_FPS);
  }

  /**
   * Chamado pelo callback de fim de frame do emulador (dispara 2x por frame lógico no modo 2 cores).
   */
  onCoreVideoFrameEnded({ callbacksPerStep = 2 } = {}) {
    if (!this.active || this.waitingForPartner) return;
    this.rawCallbackCount++;
    const step = Math.max(1, callbacksPerStep);
    if (this.rawCallbackCount % step !== 0) return;

    this.frame++;
    this._flushDueEvents();

    if (this.frame % LINK_FRAME_SYNC_INTERVAL === 0) {
      this.sendFrameSync({
        sessionId: this.sessionId,
        slot: this.localSlot,
        frame: this.frame
      });
    }
  }

  /**
   * Agenda uma entrada do jogador local para `frame + inputDelayFrames` e envia ao mediador.
   */
  handleLocalInput(button, state) {
    if (!this.active || !ALLOWED_LINK_BUTTONS.has(button)) return null;
    const normState = state === 'down' ? 'down' : state === 'up' ? 'up' : '';
    if (!normState) return null;

    if (normState === 'down') {
      this._localHeld.add(button);
    } else {
      this._localHeld.delete(button);
    }

    const targetFrame = this.frame + this.inputDelayFrames;
    const evt = {
      sessionId: this.sessionId,
      slot: this.localSlot,
      frame: targetFrame,
      button,
      state: normState,
      seq: ++this._seq
    };

    if (this.inputDelayFrames === 0) {
      this.applyButton(this.localSlot, button, normState);
    } else {
      this._pendingEvents.push(evt);
    }

    this.sendInput(evt);
    return evt;
  }

  /**
   * Recebe entrada do parceiro enviada pelo servidor mediador.
   */
  handleRemoteInput(msg) {
    if (!this.active || !msg) return false;
    if (msg.sessionId && this.sessionId && msg.sessionId !== this.sessionId) return false;
    const button = String(msg.button || '');
    const state = msg.state === 'down' ? 'down' : msg.state === 'up' ? 'up' : '';
    if (!state || !ALLOWED_LINK_BUTTONS.has(button)) return false;

    const slot = msg.slot === 1 || msg.slot === 2 ? msg.slot : this.remoteSlot;
    if (slot === this.localSlot) return false;

    const targetFrame = Number.isFinite(Number(msg.frame)) ? Math.max(0, Math.floor(Number(msg.frame))) : this.frame;
    if (targetFrame < this.frame) {
      this.lateInputCount++;
      this.lastLateDiff = this.frame - targetFrame;
      this.onLateInput({ count: this.lateInputCount, diff: this.lastLateDiff, targetFrame, frame: this.frame });
    }
    if (targetFrame <= this.frame) {
      this._applyAndTrack(slot, button, state);
    } else {
      this._pendingEvents.push({
        slot,
        frame: targetFrame,
        button,
        state,
        seq: ++this._seq
      });
    }
    return true;
  }

  /**
   * Recebe marcação de frame do parceiro e aplica ajuste fino de FPS se houver deriva.
   */
  handleRemoteFrameSync(msg) {
    if (!this.active || !msg) return this.currentTargetFps;
    if (msg.sessionId && this.sessionId && msg.sessionId !== this.sessionId) return this.currentTargetFps;
    const remoteFrame = Number(msg.frame);
    if (!Number.isFinite(remoteFrame) || remoteFrame < 0) return this.currentTargetFps;

    this.lastRemoteFrame = remoteFrame;
    const diff = this.frame - remoteFrame;

    if (diff > MAX_LINK_LEAD_FRAMES && !this.waitingForPartner) {
      this._enterCatchupPause();
    } else if (diff <= LINK_CATCHUP_RESUME_FRAMES && this.waitingForPartner) {
      this._exitCatchupPause();
    }

    const nextFps = computeLinkPacingFps(this.frame, remoteFrame);
    if (nextFps !== this.currentTargetFps) {
      const returningToBase = nextFps === LINK_BASE_FPS;
      const largeDrift = Math.abs(diff) > 20;
      const cooledDown = this.frame - this._lastFpsChangeFrame >= MIN_FPS_CHANGE_COOLDOWN_FRAMES;
      if (returningToBase || largeDrift || cooledDown) {
        this.currentTargetFps = nextFps;
        this._lastFpsChangeFrame = this.frame;
        this.setTargetFps(nextFps);
      }
    }
    return this.currentTargetFps;
  }

  _enterCatchupPause() {
    this.waitingForPartner = true;
    if (this._catchupTimer) {
      clearTimeout(this._catchupTimer);
      this._catchupTimer = null;
    }
    this._catchupTimer = setTimeout(() => {
      this._catchupTimer = null;
      if (this.waitingForPartner) {
        this._exitCatchupPause();
      }
    }, this.catchupTimeoutMs);
    this._catchupTimer.unref?.();
    this.onPauseForCatchup();
    this.onCatchupChange(true);
  }

  _exitCatchupPause() {
    if (this._catchupTimer) {
      clearTimeout(this._catchupTimer);
      this._catchupTimer = null;
    }
    if (!this.waitingForPartner) return;
    this.waitingForPartner = false;
    this.onResumeFromCatchup();
    this.onCatchupChange(false);
  }

  _applyAndTrack(slot, button, state) {
    if (slot === this.remoteSlot) {
      if (state === 'down') this._remoteHeld.add(button);
      else this._remoteHeld.delete(button);
    }
    this.applyButton(slot, button, state);
  }

  _flushDueEvents() {
    if (this._pendingEvents.length === 0) return;
    const due = [];
    const future = [];
    for (const evt of this._pendingEvents) {
      if (evt.frame <= this.frame) due.push(evt);
      else future.push(evt);
    }
    if (due.length === 0) return;

    due.sort((a, b) => a.frame - b.frame || a.slot - b.slot || a.seq - b.seq);
    this._pendingEvents = future;
    for (const evt of due) {
      this._applyAndTrack(evt.slot, evt.button, evt.state);
    }
  }

  releaseAllHeld() {
    for (const btn of Array.from(this._localHeld)) {
      this.applyButton(this.localSlot, btn, 'up');
    }
    this._localHeld.clear();
    for (const btn of Array.from(this._remoteHeld)) {
      this.applyButton(this.remoteSlot, btn, 'up');
    }
    this._remoteHeld.clear();
  }

  reset({ releaseHeld = true } = {}) {
    if (this._catchupTimer) {
      clearTimeout(this._catchupTimer);
      this._catchupTimer = null;
    }
    const wasWaiting = this.waitingForPartner;
    this.waitingForPartner = false;
    if (wasWaiting) {
      this.onResumeFromCatchup();
      this.onCatchupChange(false);
    }
    if (releaseHeld) {
      this.releaseAllHeld();
    } else {
      this._localHeld.clear();
      this._remoteHeld.clear();
    }
    this.active = false;
    this.sessionId = '';
    this.rawCallbackCount = 0;
    this.frame = 0;
    this.lastRemoteFrame = null;
    this._lastFpsChangeFrame = -Infinity;
    this._pendingEvents = [];
    this.lateInputCount = 0;
    this.lastLateDiff = 0;
    if (this.currentTargetFps !== LINK_BASE_FPS) {
      this.currentTargetFps = LINK_BASE_FPS;
      this.setTargetFps(LINK_BASE_FPS);
    }
  }
}
