/**
 * Native W3C Standard Gamepad controller for SouLinker Desktop (Windows/Linux) & Web.
 * Supports hot-plug USB/Bluetooth gamepads (Xbox, DualSense/DualShock, Switch Pro, Steam Deck, generic),
 * left analog stick with deadzone, and customizable button mapping.
 */

export const DEFAULT_GAMEPAD_MAP = {
  0: 'B',           // Bottom face button (Cross / A)
  1: 'A',           // Right face button (Circle / B)
  2: 'Y',           // Left face button (Square / X)
  3: 'X',           // Top face button (Triangle / Y)
  4: 'L',           // Left shoulder (L1 / LB)
  5: 'R',           // Right shoulder (R1 / RB)
  7: 'FastForward', // Right trigger (R2 / RT)
  8: 'Select',      // Back / Share / Minus
  9: 'Start',       // Start / Options / Plus
  12: 'Up',         // D-Pad Up
  13: 'Down',       // D-Pad Down
  14: 'Left',       // D-Pad Left
  15: 'Right',      // D-Pad Right
};

export const DEFAULT_ANALOG_DEADZONE = 0.38;

/**
 * Pure sampler that converts a W3C Gamepad snapshot into a Set of pressed logical button names.
 */
export function sampleGamepadState(
  gamepad,
  mapping = DEFAULT_GAMEPAD_MAP,
  deadzone = DEFAULT_ANALOG_DEADZONE,
) {
  const pressed = new Set();
  if (!gamepad || !gamepad.connected) return pressed;

  const buttons = gamepad.buttons || [];
  for (const [idxStr, btnName] of Object.entries(mapping)) {
    const idx = Number(idxStr);
    const btn = buttons[idx];
    if (!btn) continue;
    if (btn.pressed || (typeof btn.value === 'number' && btn.value > 0.5)) {
      pressed.add(btnName);
    }
  }

  const axes = gamepad.axes || [];
  if (axes.length >= 2) {
    const ax = Number(axes[0]) || 0;
    const ay = Number(axes[1]) || 0;
    if (ax <= -deadzone) pressed.add('Left');
    if (ax >= deadzone) pressed.add('Right');
    if (ay <= -deadzone) pressed.add('Up');
    if (ay >= deadzone) pressed.add('Down');
  }

  return pressed;
}

export class GamepadController {
  constructor({
    onPress,
    onRelease,
    onFastForwardChange,
    onConnectionChange,
    mapping = DEFAULT_GAMEPAD_MAP,
    deadzone = DEFAULT_ANALOG_DEADZONE,
  } = {}) {
    this.onPress = onPress || (() => {});
    this.onRelease = onRelease || (() => {});
    this.onFastForwardChange = onFastForwardChange || null;
    this.onConnectionChange = onConnectionChange || (() => {});
    this.mapping = { ...DEFAULT_GAMEPAD_MAP, ...mapping };
    this.deadzone = deadzone;

    this._pressed = new Set();
    this._rafId = null;
    this._running = false;
    this._activeGamepadId = null;

    this._handleConnect = (e) => {
      const gp = e?.gamepad;
      this._activeGamepadId = gp?.id || 'Controle conectado';
      this.onConnectionChange({ connected: true, id: this._activeGamepadId, index: gp?.index ?? 0 });
      this.start();
    };

    this._handleDisconnect = (e) => {
      const gp = e?.gamepad;
      this._releaseAll();
      const remaining = this.getConnectedGamepads();
      if (remaining.length > 0) {
        this._activeGamepadId = remaining[0].id;
        this.onConnectionChange({ connected: true, id: remaining[0].id, index: remaining[0].index });
      } else {
        this._activeGamepadId = null;
        this.onConnectionChange({ connected: false, id: gp?.id || '' });
        this.stop();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('gamepadconnected', this._handleConnect);
      window.addEventListener('gamepaddisconnected', this._handleDisconnect);
      const existing = this.getConnectedGamepads();
      if (existing.length > 0) {
        this._activeGamepadId = existing[0].id;
        this.start();
      }
    }
  }

  getConnectedGamepads() {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return [];
    }
    try {
      const list = navigator.getGamepads() || [];
      const out = [];
      for (let i = 0; i < list.length; i++) {
        if (list[i] && list[i].connected) out.push(list[i]);
      }
      return out;
    } catch {
      return [];
    }
  }

  getActiveGamepadName() {
    if (this._activeGamepadId) return this._activeGamepadId;
    const list = this.getConnectedGamepads();
    return list.length > 0 ? list[0].id : '';
  }

  start() {
    if (this._running || typeof requestAnimationFrame !== 'function') return;
    this._running = true;
    const loop = () => {
      if (!this._running) return;
      this.pollOnce();
      this._rafId = requestAnimationFrame(loop);
    };
    this._rafId = requestAnimationFrame(loop);
  }

  stop() {
    this._running = false;
    if (this._rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._releaseAll();
  }

  _releaseAll() {
    for (const btn of this._pressed) {
      if (btn === 'FastForward') {
        if (this.onFastForwardChange) this.onFastForwardChange(false);
      } else {
        this.onRelease(btn);
      }
    }
    this._pressed.clear();
  }

  pollOnce() {
    const pads = this.getConnectedGamepads();
    if (!pads.length) {
      if (this._pressed.size > 0) this._releaseAll();
      return;
    }

    const next = new Set();
    for (const pad of pads) {
      const padState = sampleGamepadState(pad, this.mapping, this.deadzone);
      for (const btn of padState) next.add(btn);
    }

    for (const btn of next) {
      if (!this._pressed.has(btn)) {
        if (btn === 'FastForward') {
          if (this.onFastForwardChange) this.onFastForwardChange(true);
        } else {
          this.onPress(btn);
        }
      }
    }

    for (const btn of this._pressed) {
      if (!next.has(btn)) {
        if (btn === 'FastForward') {
          if (this.onFastForwardChange) this.onFastForwardChange(false);
        } else {
          this.onRelease(btn);
        }
      }
    }

    this._pressed = next;
  }

  dispose() {
    this.stop();
    if (typeof window !== 'undefined') {
      window.removeEventListener('gamepadconnected', this._handleConnect);
      window.removeEventListener('gamepaddisconnected', this._handleDisconnect);
    }
  }
}
