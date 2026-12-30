/**
 * SouLinker Virtual Network Mailbox Bridge (SLNET v1).
 *
 * Connects a single-core GBA emulator running Pokémon FireRed Co-op (pret/pokefirered fork)
 * to a partner over WebSocket / WebRTC DataChannel without hardware SIO lockstep.
 *
 * Compatible with BOTH:
 *  1) Custom single-core mGBA 0.11.0 WASM (`mgba-net.wasm` via `_sln_net_*` exports)
 *  2) Generic `MgbaBridge` EWRAM read/write (`bridge.readBytes` / `bridge.writeBytes`)
 */

export const SLNET_MAGIC = [0x53, 0x4c, 0x4e, 0x45, 0x54, 0x30, 0x30, 0x31]; // "SLNET001"
export const SLNET_VERSION = 1;
export const SLNET_MAILBOX_SIZE = 0x840;
export const SLNET_RING_SIZE = 1024;
export const SLNET_RING_MASK = SLNET_RING_SIZE - 1;
export const SLNET_MAX_PKT_LEN = 512;

export const SLNET_OFF = {
  MAGIC: 0x000,
  VERSION: 0x008,
  CONNECTED: 0x00a,
  LOCAL_SLOT: 0x00b,
  PARTNER_ONLINE: 0x00c,
  PARTNER_COUNT: 0x00d,
  RTT_MS: 0x00e,
  FLAGS: 0x010,
  ROM_CAPS: 0x012,
  FRAME_COUNTER: 0x014,
  TX_HEAD: 0x018,
  TX_TAIL: 0x01a,
  RX_HEAD: 0x01c,
  RX_TAIL: 0x01e,
  LOCAL_POSE: 0x020,
  PARTNER_POSE: 0x030,
  TX_BUF: 0x040,
  RX_BUF: 0x440
};

export const SLNET_FLAG = {
  WILD_DOUBLE: 1 << 0,
  SHARE_TRAINER: 1 << 1,
  AUTO_2ND_MON: 1 << 2
};

export const SLNET_PKT = {
  BATTLE_WAIT_OPEN: 0x10,
  BATTLE_JOIN: 0x11,
  BATTLE_CANCEL: 0x12,
  BATTLE_ACTION: 0x20,
  BATTLE_SWITCH_IN: 0x21,
  BATTLE_END: 0x22,
  FLAG_SYNC: 0x30,
  SETTINGS_SYNC: 0x31
};

const GBA_EWRAM_BASE = 0x02000000;
const GBA_EWRAM_SIZE = 256 * 1024;

export function encodeBase64Bytes(bytes) {
  if (!bytes || !bytes.length) return '';
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return typeof btoa === 'function'
    ? btoa(bin)
    : Buffer.from(bytes).toString('base64');
}

export function decodeBase64Bytes(str) {
  if (!str || typeof str !== 'string') return new Uint8Array(0);
  if (typeof atob === 'function') {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(str, 'base64'));
}

export function findSlNetMailboxOffset(ewramBytes) {
  if (!ewramBytes || ewramBytes.length < SLNET_MAILBOX_SIZE) return -1;
  const limit = ewramBytes.length - SLNET_MAILBOX_SIZE;
  for (let off = 0; off <= limit; off += 4) {
    if (
      ewramBytes[off] === 0x53 &&
      ewramBytes[off + 1] === 0x4c &&
      ewramBytes[off + 2] === 0x4e &&
      ewramBytes[off + 3] === 0x45 &&
      ewramBytes[off + 4] === 0x54 &&
      ewramBytes[off + 5] === 0x30 &&
      ewramBytes[off + 6] === 0x30 &&
      ewramBytes[off + 7] === 0x31
    ) {
      const ver = ewramBytes[off + 8] | (ewramBytes[off + 9] << 8);
      if (ver === SLNET_VERSION) return off;
    }
  }
  return -1;
}

export class SouLinkerNetBridge {
  constructor({ bridge = null, onSendPose = null, onSendPacket = null, onStatusChange = null } = {}) {
    this.bridge = bridge;
    this.onSendPose = onSendPose;
    this.onSendPacket = onSendPacket;
    this.onStatusChange = onStatusChange;

    this.mailboxAddr = 0; // GBA address 0x02xxxxxx once discovered
    this.detected = false;
    this.connected = false;
    this.localSlot = 0;
    this.partnerOnline = false;
    this.rttMs = 0;
    this.flags = SLNET_FLAG.SHARE_TRAINER | SLNET_FLAG.AUTO_2ND_MON;

    this._lastLocalSeq = -1;
    this._lastPoseSentAt = 0;
    this._poseThrottleMs = 45; // ~22 Hz max pose updates
    this._pendingRxQueue = [];
    this._lastPartnerPoseBytes = null;
    this._scanCooldown = 0;
    this.localState = 0;
    this.localTrainerId = 0;
    this.localPose = null;
    this.singleTruthBattle = false;
    this._lastWrittenHdrSig = '';
    this._lastHdrWriteAt = 0;
  }

  reset() {
    this.mailboxAddr = 0;
    this.detected = false;
    this._lastLocalSeq = -1;
    this._lastPoseSentAt = 0;
    this._pendingRxQueue.length = 0;
    this._lastPartnerPoseBytes = null;
    this._scanCooldown = 0;
    this.localState = 0;
    this.localTrainerId = 0;
    this.localPose = null;
    this.singleTruthBattle = false;
    this._lastWrittenHdrSig = '';
    this._lastHdrWriteAt = 0;
  }

  getLocalPose() {
    return this.localPose ? { ...this.localPose } : null;
  }

  isInCoopBattle() {
    return Boolean(this.detected && this.localState === 2);
  }

  setSingleTruthBattle(enabled) {
    const next = Boolean(enabled);
    if (this.singleTruthBattle === next) return;
    this.singleTruthBattle = next;
    this._writeHeaderStatus(true);
  }

  setLinkState({ connected, localSlot, partnerOnline, rttMs, flags, skipWrite = false } = {}) {
    if (typeof connected === 'boolean') this.connected = connected;
    if (typeof localSlot === 'number') this.localSlot = localSlot & 0xff;
    if (typeof partnerOnline === 'boolean') this.partnerOnline = partnerOnline;
    if (typeof rttMs === 'number' && Number.isFinite(rttMs)) {
      this.rttMs = Math.max(0, Math.min(65535, Math.round(rttMs)));
    }
    if (typeof flags === 'number') this.flags = flags & 0xffff;
    if (!skipWrite) {
      this._writeHeaderStatus();
    }
  }

  discoverMailbox() {
    if (!this.bridge) return false;
    if (this.mailboxAddr > 0) {
      const hdr = this.bridge.readBytes(this.mailboxAddr, 10);
      if (hdr && hdr.length === 10 && hdr[0] === 0x53 && hdr[7] === 0x31 && (hdr[8] | (hdr[9] << 8)) === SLNET_VERSION) {
        return true;
      }
      this.mailboxAddr = 0;
      this.detected = false;
    }

    const ewram = this.bridge.readBytes(GBA_EWRAM_BASE, GBA_EWRAM_SIZE);
    if (!ewram || ewram.length < SLNET_MAILBOX_SIZE) return false;

    const off = findSlNetMailboxOffset(ewram);
    if (off >= 0) {
      this.mailboxAddr = GBA_EWRAM_BASE + off;
      this.detected = true;
      this._writeHeaderStatus(true);
      if (this._lastPartnerPoseBytes) {
        this.bridge.writeBytes(this.mailboxAddr + SLNET_OFF.PARTNER_POSE, this._lastPartnerPoseBytes);
      }
      if (this.onStatusChange) {
        this.onStatusChange({ detected: true, mailboxAddr: this.mailboxAddr });
      }
      return true;
    }
    return false;
  }

  _writeHeaderStatus(force = false, nowMs = Date.now()) {
    if (!this.bridge || !this.mailboxAddr) return;
    const effectivePartnerOnline = this.singleTruthBattle ? false : this.partnerOnline;
    const buf = new Uint8Array(8);
    buf[0] = this.connected ? 1 : 0;
    buf[1] = this.localSlot & 0xff;
    buf[2] = effectivePartnerOnline ? 1 : 0;
    buf[3] = effectivePartnerOnline ? 1 : 0;
    buf[4] = this.rttMs & 0xff;
    buf[5] = (this.rttMs >> 8) & 0xff;
    buf[6] = this.flags & 0xff;
    buf[7] = (this.flags >> 8) & 0xff;
    const sig = `${buf[0]}:${buf[1]}:${buf[2]}:${buf[4]}:${buf[5]}:${buf[6]}:${buf[7]}`;
    if (!force && sig === this._lastWrittenHdrSig && nowMs - this._lastHdrWriteAt < 500) {
      return;
    }
    this._lastWrittenHdrSig = sig;
    this._lastHdrWriteAt = nowMs;
    this.bridge.writeBytes(this.mailboxAddr + SLNET_OFF.CONNECTED, buf);
  }

  receivePartnerPose(poseBytes) {
    if (!poseBytes || poseBytes.length !== 16) return false;
    const copy = poseBytes instanceof Uint8Array ? new Uint8Array(poseBytes) : new Uint8Array(poseBytes);
    this._lastPartnerPoseBytes = copy;
    if (this.bridge && this.mailboxAddr) {
      this.bridge.writeBytes(this.mailboxAddr + SLNET_OFF.PARTNER_POSE, copy);
      return true;
    }
    return false;
  }

  receivePartnerPacket(framedBytes) {
    if (!framedBytes || framedBytes.length < 4 || framedBytes.length > SLNET_MAX_PKT_LEN + 4) {
      return false;
    }
    const copy = framedBytes instanceof Uint8Array ? new Uint8Array(framedBytes) : new Uint8Array(framedBytes);
    this._pendingRxQueue.push(copy);
    this._flushRxQueue();
    return true;
  }

  injectLocalRxPacket(framedBytes) {
    return this.receivePartnerPacket(framedBytes);
  }

  _flushRxQueue() {
    if (!this.bridge || !this.mailboxAddr || this._pendingRxQueue.length === 0) return;
    while (this._pendingRxQueue.length > 0) {
      const framed = this._pendingRxQueue[0];
      const ptrs = this.bridge.readBytes(this.mailboxAddr + SLNET_OFF.RX_HEAD, 4);
      if (!ptrs || ptrs.length < 4) break;
      const head = (ptrs[0] | (ptrs[1] << 8)) & SLNET_RING_MASK;
      const tail = (ptrs[2] | (ptrs[3] << 8)) & SLNET_RING_MASK;
      const used = (head - tail) & SLNET_RING_MASK;
      const freeSpace = SLNET_RING_SIZE - 1 - used;
      if (freeSpace < framed.length) break;

      const end = head + framed.length;
      if (end <= SLNET_RING_SIZE) {
        this.bridge.writeBytes(this.mailboxAddr + SLNET_OFF.RX_BUF + head, framed);
      } else {
        const firstPart = SLNET_RING_SIZE - head;
        this.bridge.writeBytes(this.mailboxAddr + SLNET_OFF.RX_BUF + head, framed.subarray(0, firstPart));
        this.bridge.writeBytes(this.mailboxAddr + SLNET_OFF.RX_BUF, framed.subarray(firstPart));
      }

      const nextHead = (head + framed.length) & SLNET_RING_MASK;
      this.bridge.writeBytes(
        this.mailboxAddr + SLNET_OFF.RX_HEAD,
        new Uint8Array([nextHead & 0xff, (nextHead >> 8) & 0xff])
      );
      this._pendingRxQueue.shift();
    }
  }

  _drainTxQueue() {
    if (!this.bridge || !this.mailboxAddr) return;
    for (let safety = 0; safety < 16; safety += 1) {
      const ptrs = this.bridge.readBytes(this.mailboxAddr + SLNET_OFF.TX_HEAD, 4);
      if (!ptrs || ptrs.length < 4) break;
      const head = (ptrs[0] | (ptrs[1] << 8)) & SLNET_RING_MASK;
      const tail = (ptrs[2] | (ptrs[3] << 8)) & SLNET_RING_MASK;
      const avail = (head - tail) & SLNET_RING_MASK;
      if (avail < 4) break;

      const txRing = this.bridge.readBytes(this.mailboxAddr + SLNET_OFF.TX_BUF, SLNET_RING_SIZE);
      if (!txRing || txRing.length < SLNET_RING_SIZE) break;

      const payloadLen = txRing[(tail + 2) & SLNET_RING_MASK] | (txRing[(tail + 3) & SLNET_RING_MASK] << 8);
      if (payloadLen > SLNET_MAX_PKT_LEN) {
        // Resync corrupted ring
        this.bridge.writeBytes(
          this.mailboxAddr + SLNET_OFF.TX_TAIL,
          new Uint8Array([head & 0xff, (head >> 8) & 0xff])
        );
        break;
      }
      const totalLen = 4 + payloadLen;
      if (avail < totalLen) break;

      const framed = new Uint8Array(totalLen);
      for (let i = 0; i < totalLen; i += 1) {
        framed[i] = txRing[(tail + i) & SLNET_RING_MASK];
      }

      const nextTail = (tail + totalLen) & SLNET_RING_MASK;
      this.bridge.writeBytes(
        this.mailboxAddr + SLNET_OFF.TX_TAIL,
        new Uint8Array([nextTail & 0xff, (nextTail >> 8) & 0xff])
      );

      if (this.onSendPacket) {
        this.onSendPacket(framed);
      }
    }
  }

  tick(nowMs = Date.now()) {
    if (!this.bridge) return false;
    if (!this.mailboxAddr) {
      if (this._scanCooldown > 0) {
        this._scanCooldown -= 1;
        return false;
      }
      this._scanCooldown = 15;
      if (!this.discoverMailbox()) return false;
    }

    this._writeHeaderStatus(false, nowMs);
    this._flushRxQueue();
    this._drainTxQueue();

    const poseBytes = this.bridge.readBytes(this.mailboxAddr + SLNET_OFF.LOCAL_POSE, 16);
    if (poseBytes && poseBytes.length === 16) {
      this.localState = poseBytes[9];
      this.localTrainerId = poseBytes[10] | (poseBytes[11] << 8);
      const seq = poseBytes[12] | (poseBytes[13] << 8);
      const mapGroup = poseBytes[0];
      const mapNum = poseBytes[1];
      const x = ((poseBytes[2] | (poseBytes[3] << 8)) << 16) >> 16;
      const y = ((poseBytes[4] | (poseBytes[5] << 8)) << 16) >> 16;
      if (
        mapGroup <= 45 &&
        mapNum <= 140 &&
        x >= -10 &&
        y >= -10 &&
        x <= 512 &&
        y <= 512 &&
        !(mapGroup === 0 && mapNum === 0 && x === 0 && y === 0 && seq === 0)
      ) {
        const dirCode = poseBytes[6] & 0x0f;
        const facing =
          dirCode === 2 ? 'up' : dirCode === 3 ? 'left' : dirCode === 4 ? 'right' : 'down';
        const flags = poseBytes[14] | (poseBytes[15] << 8);
        this.localPose = {
          mapGroup,
          mapNum,
          x,
          y,
          facing,
          moving: (flags & 1) !== 0,
          gender: poseBytes[8] === 1 ? 1 : 0,
          inBattle: this.localState === 2,
          seq
        };
      }
      if (seq !== this._lastLocalSeq && nowMs - this._lastPoseSentAt >= this._poseThrottleMs) {
        this._lastLocalSeq = seq;
        this._lastPoseSentAt = nowMs;
        if (this.onSendPose) {
          this.onSendPose(new Uint8Array(poseBytes));
        }
      }
    }
    return true;
  }
}
