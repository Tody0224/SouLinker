/**
 * Pure JavaScript BPS (Beat Patching System v1) Encoder & Decoder with CRC32 verification.
 *
 * Used by SouLinker to:
 *  - Apply `firered-coop-slnet.bps` automatically in the browser onto a user-supplied FireRed 1.0 ROM
 *  - Generate compact `.bps` patches from baseline FireRed 1.0 -> FireRed Co-op ROM during builds
 */

const BPS_MAGIC = [0x42, 0x50, 0x53, 0x31]; // "BPS1"

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readU32LE(buf, off) {
  return (
    (buf[off] |
      (buf[off + 1] << 8) |
      (buf[off + 2] << 16) |
      (buf[off + 3] << 24)) >>>
    0
  );
}

function writeU32LE(arr, val) {
  arr.push(val & 0xff, (val >>> 8) & 0xff, (val >>> 16) & 0xff, (val >>> 24) & 0xff);
}

function encodeVarInt(arr, value) {
  let data = value;
  while (true) {
    const x = data & 0x7f;
    data = Math.floor(data / 128);
    if (data === 0) {
      arr.push(0x80 | x);
      break;
    }
    arr.push(x);
    data -= 1;
  }
}

/**
 * Applies a standard BPS1 patch to `sourceBytes` and verifies source, target, and patch CRC32.
 * @param {Uint8Array} sourceBytes
 * @param {Uint8Array} patchBytes
 * @param {{ verifySourceCrc?: boolean }} [options]
 * @returns {Uint8Array}
 */
export function applyBpsPatch(sourceBytes, patchBytes, { verifySourceCrc = true } = {}) {
  if (!(sourceBytes instanceof Uint8Array) || !(patchBytes instanceof Uint8Array)) {
    throw new Error('BPS: sourceBytes e patchBytes precisam ser Uint8Array.');
  }
  if (patchBytes.length < 19) {
    throw new Error('BPS: patch truncado ou inválido.');
  }
  for (let i = 0; i < 4; i += 1) {
    if (patchBytes[i] !== BPS_MAGIC[i]) {
      throw new Error('BPS: assinatura mágica inválida (esperado BPS1).');
    }
  }

  const footerOff = patchBytes.length - 12;
  const expectedSourceCrc = readU32LE(patchBytes, footerOff);
  const expectedTargetCrc = readU32LE(patchBytes, footerOff + 4);
  const expectedPatchCrc = readU32LE(patchBytes, footerOff + 8);

  const actualPatchCrc = crc32(patchBytes.subarray(0, patchBytes.length - 4));
  if (actualPatchCrc !== expectedPatchCrc) {
    throw new Error('BPS: checksum do arquivo de patch corrompido.');
  }

  if (verifySourceCrc) {
    const actualSourceCrc = crc32(sourceBytes);
    if (actualSourceCrc !== expectedSourceCrc) {
      throw new Error(
        `BPS: ROM base incompatível (CRC32 atual 0x${actualSourceCrc.toString(16).padStart(8, '0')}, esperado 0x${expectedSourceCrc.toString(16).padStart(8, '0')}).`
      );
    }
  }

  let offset = 4;
  const readVarInt = () => {
    let data = 0;
    let shift = 1;
    while (offset < footerOff) {
      const x = patchBytes[offset++];
      data += (x & 0x7f) * shift;
      if (x & 0x80) return data;
      shift *= 128;
      data += shift;
    }
    throw new Error('BPS: fim inesperado ao ler varint.');
  };

  const sourceSize = readVarInt();
  const targetSize = readVarInt();
  const metadataSize = readVarInt();
  offset += metadataSize;

  if (verifySourceCrc && sourceBytes.length !== sourceSize) {
    throw new Error(`BPS: tamanho da ROM base inválido (${sourceBytes.length} != ${sourceSize}).`);
  }

  const target = new Uint8Array(targetSize);
  let outputOffset = 0;
  let sourceRelativeOffset = 0;
  let targetRelativeOffset = 0;

  while (offset < footerOff) {
    const data = readVarInt();
    const command = data & 3;
    const length = Math.floor(data / 4) + 1;

    if (command === 0) {
      // SourceRead
      for (let i = 0; i < length; i += 1) {
        target[outputOffset] = outputOffset < sourceBytes.length ? sourceBytes[outputOffset] : 0;
        outputOffset += 1;
      }
    } else if (command === 1) {
      // TargetRead
      for (let i = 0; i < length; i += 1) {
        target[outputOffset++] = patchBytes[offset++];
      }
    } else if (command === 2) {
      // SourceCopy
      const rel = readVarInt();
      sourceRelativeOffset += (rel & 1 ? -1 : 1) * Math.floor(rel / 2);
      for (let i = 0; i < length; i += 1) {
        target[outputOffset++] = sourceBytes[sourceRelativeOffset++];
      }
    } else {
      // TargetCopy
      const rel = readVarInt();
      targetRelativeOffset += (rel & 1 ? -1 : 1) * Math.floor(rel / 2);
      for (let i = 0; i < length; i += 1) {
        target[outputOffset++] = target[targetRelativeOffset++];
      }
    }
  }

  const actualTargetCrc = crc32(target);
  if (actualTargetCrc !== expectedTargetCrc) {
    throw new Error('BPS: checksum da ROM final não confere após aplicar o patch.');
  }
  return target;
}

/**
 * Generates a linear BPS1 patch (SourceRead / TargetRead + RLE TargetCopy for 0xFF/0x00 padding)
 * from `sourceBytes` to `targetBytes`. Fast O(N) encoding suitable for 16 MB GBA ROMs.
 * @param {Uint8Array} sourceBytes
 * @param {Uint8Array} targetBytes
 * @param {string} [metadataJson]
 * @returns {Uint8Array}
 */
export function createBpsPatch(sourceBytes, targetBytes, metadataJson = '') {
  const out = [...BPS_MAGIC];
  encodeVarInt(out, sourceBytes.length);
  encodeVarInt(out, targetBytes.length);

  const metaBytes = metadataJson ? new TextEncoder().encode(metadataJson) : new Uint8Array(0);
  encodeVarInt(out, metaBytes.length);
  for (let i = 0; i < metaBytes.length; i += 1) {
    out.push(metaBytes[i]);
  }

  const len = targetBytes.length;
  let pos = 0;
  let targetRel = 0;

  while (pos < len) {
    // 1) Check SourceRead run (identical bytes at same offset)
    let same = 0;
    while (pos + same < len && pos + same < sourceBytes.length && targetBytes[pos + same] === sourceBytes[pos + same]) {
      same += 1;
    }
    if (same >= 4 || (same > 0 && pos + same === len)) {
      encodeVarInt(out, ((same - 1) * 4) | 0);
      pos += same;
      continue;
    }

    // 2) Check repeated-byte run (great for GBA 0xFF / 0x00 padding blocks) via TargetCopy
    if (pos > 0 && targetBytes[pos] === targetBytes[pos - 1]) {
      let rle = 0;
      const val = targetBytes[pos - 1];
      while (pos + rle < len && targetBytes[pos + rle] === val) {
        rle += 1;
      }
      if (rle >= 8) {
        const wantedOff = pos - 1;
        const delta = wantedOff - targetRel;
        encodeVarInt(out, ((rle - 1) * 4) | 3);
        encodeVarInt(out, delta < 0 ? ((-delta) * 2) | 1 : delta * 2);
        targetRel = wantedOff + rle;
        pos += rle;
        continue;
      }
    }

    // 3) Collect literal TargetRead run until next SourceRead >= 4 or RLE >= 8
    const start = pos;
    pos += 1;
    while (pos < len) {
      let nextSame = 0;
      while (
        nextSame < 4 &&
        pos + nextSame < len &&
        pos + nextSame < sourceBytes.length &&
        targetBytes[pos + nextSame] === sourceBytes[pos + nextSame]
      ) {
        nextSame += 1;
      }
      if (nextSame >= 4) break;

      if (pos > 0 && targetBytes[pos] === targetBytes[pos - 1]) {
        let nextRle = 0;
        const v = targetBytes[pos - 1];
        while (nextRle < 8 && pos + nextRle < len && targetBytes[pos + nextRle] === v) {
          nextRle += 1;
        }
        if (nextRle >= 8) break;
      }
      pos += 1;
    }

    const diffLen = pos - start;
    encodeVarInt(out, ((diffLen - 1) * 4) | 1);
    for (let i = start; i < pos; i += 1) {
      out.push(targetBytes[i]);
    }
  }

  writeU32LE(out, crc32(sourceBytes));
  writeU32LE(out, crc32(targetBytes));
  const body = new Uint8Array(out.length + 4);
  body.set(out, 0);
  const patchCrc = crc32(body.subarray(0, out.length));
  body[out.length] = patchCrc & 0xff;
  body[out.length + 1] = (patchCrc >>> 8) & 0xff;
  body[out.length + 2] = (patchCrc >>> 16) & 0xff;
  body[out.length + 3] = (patchCrc >>> 24) & 0xff;
  return body;
}
