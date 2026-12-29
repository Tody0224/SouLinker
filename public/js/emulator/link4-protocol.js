/**
 * Protocolo compartilhado, conversão de keymask GBA (10 bits) e persistência de saves
 * para o modo Cabo Link 2-4 Jogadores (Host-Browser mGBA 4-Core + WebRTC P2P).
 */

export const GBA_KEY_BITS = Object.freeze({
  A: 1 << 0,
  B: 1 << 1,
  Select: 1 << 2,
  Start: 1 << 3,
  Right: 1 << 4,
  Left: 1 << 5,
  Up: 1 << 6,
  Down: 1 << 7,
  R: 1 << 8,
  L: 1 << 9
});

export const GBA_KEY_MASK_ALL = 0x03ff;

export const DEFAULT_RTC_ICE_SERVERS = Object.freeze([
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
]);

const GUEST_SAVE_STORAGE_PREFIX = 'sl_link4_guest_save_v1:';

export function applyButtonToKeymask(keymask, btnId, state) {
  const bit = GBA_KEY_BITS[btnId];
  const current = (Number(keymask) || 0) & GBA_KEY_MASK_ALL;
  if (!bit) return current;
  return state === 'down' ? (current | bit) & GBA_KEY_MASK_ALL : current & ~bit & GBA_KEY_MASK_ALL;
}

export function keymaskToButtons(keymask) {
  const mask = (Number(keymask) || 0) & GBA_KEY_MASK_ALL;
  const active = [];
  for (const [btn, bit] of Object.entries(GBA_KEY_BITS)) {
    if (mask & bit) active.push(btn);
  }
  return active;
}

/**
 * Codifica (keymask 10-bit, seq 16-bit) em pacote binário compacto de 4 bytes para RTCDataChannel.
 * Layout little-endian: [maskLo, maskHi, seqLo, seqHi]
 */
export function encodeInputPacket(keymask, seq) {
  const mask = (Number(keymask) || 0) & GBA_KEY_MASK_ALL;
  const s = (Number(seq) || 0) & 0xffff;
  const buf = new Uint8Array(4);
  buf[0] = mask & 0xff;
  buf[1] = (mask >> 8) & 0x03;
  buf[2] = s & 0xff;
  buf[3] = (s >> 8) & 0xff;
  return buf;
}

/**
 * Decodifica pacote binário (ArrayBuffer / Uint8Array) ou JSON de input remoto.
 */
export function decodeInputPacket(payload) {
  if (!payload) return null;
  if (payload instanceof ArrayBuffer) {
    if (payload.byteLength < 4) return null;
    const view = new Uint8Array(payload);
    return {
      keymask: (view[0] | (view[1] << 8)) & GBA_KEY_MASK_ALL,
      seq: (view[2] | (view[3] << 8)) & 0xffff
    };
  }
  if (ArrayBuffer.isView(payload)) {
    const view = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
    if (view.byteLength < 4) return null;
    return {
      keymask: (view[0] | (view[1] << 8)) & GBA_KEY_MASK_ALL,
      seq: (view[2] | (view[3] << 8)) & 0xffff
    };
  }
  if (typeof payload === 'string') {
    try {
      const parsed = JSON.parse(payload);
      if (parsed && typeof parsed.keymask === 'number') {
        return {
          keymask: parsed.keymask & GBA_KEY_MASK_ALL,
          seq: (Number(parsed.seq) || 0) & 0xffff
        };
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Compara números de sequência uint16 considerando wrap-around.
 * Retorna true se `nextSeq` for mais recente ou igual a `lastSeq`.
 */
export function isSeqNewerOrEqual(nextSeq, lastSeq) {
  if (lastSeq < 0) return true;
  const diff = ((nextSeq - lastSeq) & 0xffff);
  return diff < 0x8000;
}

export function uint8ToBase64(bytes) {
  if (!bytes || !bytes.length) return '';
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return btoa(binary);
}

export function base64ToUint8(b64) {
  if (!b64 || typeof b64 !== 'string') return null;
  try {
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(b64, 'base64');
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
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

function guestSaveStorageKey(roomId, romTitle = '') {
  const safeRoom = String(roomId || 'default').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'default';
  const safeRom = String(romTitle || 'gba').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24) || 'gba';
  return `${GUEST_SAVE_STORAGE_PREFIX}${safeRoom}:${safeRom}`;
}

export function saveGuestSaveToStorage(roomId, romTitle, saveBase64) {
  if (typeof localStorage === 'undefined' || !saveBase64) return false;
  try {
    localStorage.setItem(
      guestSaveStorageKey(roomId, romTitle),
      JSON.stringify({
        updatedAt: Date.now(),
        romTitle: String(romTitle || ''),
        saveBase64: String(saveBase64)
      })
    );
    return true;
  } catch {
    return false;
  }
}

export function loadGuestSaveFromStorage(roomId, romTitle = '') {
  if (typeof localStorage === 'undefined') return null;
  try {
    const exact = localStorage.getItem(guestSaveStorageKey(roomId, romTitle));
    if (exact) {
      const parsed = JSON.parse(exact);
      if (parsed?.saveBase64) return parsed;
    }
    // Fallback: procura qualquer save recente da mesma sala
    const prefix = `${GUEST_SAVE_STORAGE_PREFIX}${String(roomId || 'default').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'default'}:`;
    let latest = null;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const item = JSON.parse(localStorage.getItem(k) || 'null');
      if (item?.saveBase64 && (!latest || (item.updatedAt || 0) > (latest.updatedAt || 0))) {
        latest = item;
      }
    }
    return latest;
  } catch {
    return null;
  }
}
