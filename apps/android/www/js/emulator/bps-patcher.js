/**
 * Pure JavaScript Universal ROM Patcher — BPS (Beat Patching System v1) & IPS (International Patching System).
 * Clean-room local binary patcher supporting user-supplied .bps and .ips files.
 */

const BPS_MAGIC = [0x42, 0x50, 0x53, 0x31]; // "BPS1"
const IPS_MAGIC = [0x50, 0x41, 0x54, 0x43, 0x48]; // "PATCH"
const IPS_EOF = 0x454f46; // "EOF"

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
 * Detects patch format ('bps' | 'ips' | null) from binary magic header or file name.
 */
export function detectPatchFormat(patchBytes, fileName = '') {
  if (patchBytes instanceof Uint8Array) {
    if (
      patchBytes.length >= 4 &&
      patchBytes[0] === BPS_MAGIC[0] &&
      patchBytes[1] === BPS_MAGIC[1] &&
      patchBytes[2] === BPS_MAGIC[2] &&
      patchBytes[3] === BPS_MAGIC[3]
    ) {
      return 'bps';
    }
    if (
      patchBytes.length >= 8 &&
      patchBytes[0] === IPS_MAGIC[0] &&
      patchBytes[1] === IPS_MAGIC[1] &&
      patchBytes[2] === IPS_MAGIC[2] &&
      patchBytes[3] === IPS_MAGIC[3] &&
      patchBytes[4] === IPS_MAGIC[4]
    ) {
      return 'ips';
    }
  }
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.bps')) return 'bps';
  if (lower.endsWith('.ips')) return 'ips';
  return null;
}

/**
 * Applies a standard BPS1 patch to `sourceBytes` and verifies source, target, and patch CRC32.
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
      for (let i = 0; i < length; i += 1) {
        target[outputOffset] = outputOffset < sourceBytes.length ? sourceBytes[outputOffset] : 0;
        outputOffset += 1;
      }
    } else if (command === 1) {
      for (let i = 0; i < length; i += 1) {
        target[outputOffset++] = patchBytes[offset++];
      }
    } else if (command === 2) {
      const rel = readVarInt();
      sourceRelativeOffset += (rel & 1 ? -1 : 1) * Math.floor(rel / 2);
      for (let i = 0; i < length; i += 1) {
        target[outputOffset++] = sourceBytes[sourceRelativeOffset++];
      }
    } else {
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
 * Applies a standard IPS patch (including RLE records and optional 3-byte truncation suffix).
 */
export function applyIpsPatch(sourceBytes, patchBytes) {
  if (!(sourceBytes instanceof Uint8Array) || !(patchBytes instanceof Uint8Array)) {
    throw new Error('IPS: sourceBytes e patchBytes precisam ser Uint8Array.');
  }
  if (patchBytes.length < 8) {
    throw new Error('IPS: patch truncado ou inválido.');
  }
  for (let i = 0; i < 5; i += 1) {
    if (patchBytes[i] !== IPS_MAGIC[i]) {
      throw new Error('IPS: assinatura mágica inválida (esperado PATCH).');
    }
  }

  const records = [];
  let pos = 5;
  let maxLen = sourceBytes.length;
  let truncateSize = null;
  let foundEof = false;

  while (pos + 3 <= patchBytes.length) {
    const offset = (patchBytes[pos] << 16) | (patchBytes[pos + 1] << 8) | patchBytes[pos + 2];
    pos += 3;
    if (offset === IPS_EOF) {
      foundEof = true;
      if (pos + 3 === patchBytes.length) {
        truncateSize = (patchBytes[pos] << 16) | (patchBytes[pos + 1] << 8) | patchBytes[pos + 2];
      }
      break;
    }
    if (pos + 2 > patchBytes.length) {
      throw new Error('IPS: registro incompleto.');
    }
    const size = (patchBytes[pos] << 8) | patchBytes[pos + 1];
    pos += 2;
    if (size === 0) {
      if (pos + 3 > patchBytes.length) {
        throw new Error('IPS: registro RLE incompleto.');
      }
      const rleLen = (patchBytes[pos] << 8) | patchBytes[pos + 1];
      const value = patchBytes[pos + 2];
      pos += 3;
      records.push({ type: 'rle', offset, length: rleLen, value });
      if (offset + rleLen > maxLen) maxLen = offset + rleLen;
    } else {
      if (pos + size > patchBytes.length) {
        throw new Error('IPS: dados do registro truncados.');
      }
      const data = patchBytes.subarray(pos, pos + size);
      pos += size;
      records.push({ type: 'raw', offset, data });
      if (offset + size > maxLen) maxLen = offset + size;
    }
  }

  if (!foundEof) {
    throw new Error('IPS: marcador EOF ausente.');
  }

  const finalLen = truncateSize != null ? truncateSize : maxLen;
  const target = new Uint8Array(Math.max(finalLen, maxLen));
  target.set(sourceBytes, 0);

  for (const rec of records) {
    if (rec.type === 'rle') {
      target.fill(rec.value, rec.offset, rec.offset + rec.length);
    } else {
      target.set(rec.data, rec.offset);
    }
  }

  return finalLen < target.length ? target.slice(0, finalLen) : target;
}

/**
 * Generates an IPS patch from `sourceBytes` to `targetBytes` (up to 16 MB offsets).
 */
export function createIpsPatch(sourceBytes, targetBytes) {
  const out = [...IPS_MAGIC];
  const len = targetBytes.length;
  let pos = 0;

  while (pos < len) {
    if (pos < sourceBytes.length && sourceBytes[pos] === targetBytes[pos]) {
      pos += 1;
      continue;
    }

    let start = pos;
    if (start === IPS_EOF && start > 0) {
      start -= 1;
    }

    // Detect RLE run >= 8 bytes
    let rle = 0;
    const val = targetBytes[start];
    while (start + rle < len && rle < 0xffff && targetBytes[start + rle] === val) {
      rle += 1;
    }
    if (rle >= 8) {
      out.push((start >>> 16) & 0xff, (start >>> 8) & 0xff, start & 0xff);
      out.push(0x00, 0x00);
      out.push((rle >>> 8) & 0xff, rle & 0xff, val);
      pos = start + rle;
      continue;
    }

    let end = start + 1;
    while (end < len && end - start < 0xffff) {
      if (end < sourceBytes.length && sourceBytes[end] === targetBytes[end]) {
        let sameRun = 0;
        while (
          sameRun < 6 &&
          end + sameRun < len &&
          end + sameRun < sourceBytes.length &&
          sourceBytes[end + sameRun] === targetBytes[end + sameRun]
        ) {
          sameRun += 1;
        }
        if (sameRun >= 6) break;
      }
      end += 1;
    }

    const chunkLen = end - start;
    out.push((start >>> 16) & 0xff, (start >>> 8) & 0xff, start & 0xff);
    out.push((chunkLen >>> 8) & 0xff, chunkLen & 0xff);
    for (let i = start; i < end; i += 1) {
      out.push(targetBytes[i]);
    }
    pos = end;
  }

  out.push(0x45, 0x4f, 0x46); // "EOF"
  if (targetBytes.length < sourceBytes.length) {
    out.push((targetBytes.length >>> 16) & 0xff, (targetBytes.length >>> 8) & 0xff, targetBytes.length & 0xff);
  }
  return new Uint8Array(out);
}

/**
 * Universal patcher: auto-detects BPS1 or IPS and returns `{ format, bytes }`.
 */
export function applyUniversalPatch(sourceBytes, patchBytes, { fileName = '', verifySourceCrc = true } = {}) {
  const format = detectPatchFormat(patchBytes, fileName);
  if (format === 'bps') {
    return {
      format: 'bps',
      bytes: applyBpsPatch(sourceBytes, patchBytes, { verifySourceCrc }),
    };
  }
  if (format === 'ips') {
    return {
      format: 'ips',
      bytes: applyIpsPatch(sourceBytes, patchBytes),
    };
  }
  throw new Error('Formato de patch não suportado. Utilize arquivos .bps ou .ips válidos.');
}

/**
 * Generates a linear BPS1 patch from `sourceBytes` to `targetBytes`.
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
    let same = 0;
    while (pos + same < len && pos + same < sourceBytes.length && targetBytes[pos + same] === sourceBytes[pos + same]) {
      same += 1;
    }
    if (same >= 4 || (same > 0 && pos + same === len)) {
      encodeVarInt(out, ((same - 1) * 4) | 0);
      pos += same;
      continue;
    }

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
