#!/usr/bin/env node
/**
 * Generates an optimized BPS1 delta patch (`public/patches/firered-coop-slnet.bps`)
 * from retail Pokémon FireRed (USA) v1.0 to our compiled FireRed Co-op (SLNET) ROM,
 * using SourceRead + hash-indexed SourceCopy + TargetCopy RLE so graphics/audio/maps
 * are copied by reference from the user's retail ROM.
 */
import fs from 'node:fs';
import path from 'node:path';
import { applyBpsPatch, crc32 } from '../public/js/emulator/bps-patcher.js';

const sourcePath = process.argv[2] || '/tmp/firered_vanilla_1_0.gba';
const targetPath = process.argv[3] || '/tmp/firered_coop_slnet.gba';
const outPath = process.argv[4] || path.resolve('public/patches/firered-coop-slnet.bps');

const source = new Uint8Array(fs.readFileSync(sourcePath));
const target = new Uint8Array(fs.readFileSync(targetPath));

console.log(`[BPS] Source: ${sourcePath} (${source.length}B, CRC32=0x${crc32(source).toString(16).padStart(8, '0')})`);
console.log(`[BPS] Target: ${targetPath} (${target.length}B, CRC32=0x${crc32(target).toString(16).padStart(8, '0')})`);

const BLOCK = 16;
const HASH_BITS = 20; // 1M slots (~4 MB Int32Array)
const HASH_SIZE = 1 << HASH_BITS;
const HASH_MASK = HASH_SIZE - 1;
const hashTable = new Int32Array(HASH_SIZE).fill(-1);

function hash16(buf, off) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < BLOCK; i += 4) {
    const w =
      (buf[off + i] |
        (buf[off + i + 1] << 8) |
        (buf[off + i + 2] << 16) |
        (buf[off + i + 3] << 24)) >>>
      0;
    h = Math.imul(h ^ w, 16777619) >>> 0;
  }
  return (h ^ (h >>> 12)) & HASH_MASK;
}

// Index source ROM every 4 bytes (GBA word alignment)
for (let i = 0; i + BLOCK <= source.length; i += 4) {
  const h = hash16(source, i);
  if (hashTable[h] === -1) {
    hashTable[h] = i;
  }
}

const out = [0x42, 0x50, 0x53, 0x31]; // "BPS1"
function encodeVarInt(value) {
  let data = value;
  while (true) {
    const x = data & 0x7f;
    data = Math.floor(data / 128);
    if (data === 0) {
      out.push(0x80 | x);
      break;
    }
    out.push(x);
    data -= 1;
  }
}

encodeVarInt(source.length);
encodeVarInt(target.length);
const meta = new TextEncoder().encode(JSON.stringify({ name: 'SouLinker FireRed Co-op SLNET v1' }));
encodeVarInt(meta.length);
for (let i = 0; i < meta.length; i += 1) out.push(meta[i]);

let pos = 0;
let sourceRel = 0;
let targetRel = 0;
let litStart = -1;

function flushLiteral(endPos) {
  if (litStart < 0 || endPos <= litStart) {
    litStart = -1;
    return;
  }
  const len = endPos - litStart;
  encodeVarInt(((len - 1) * 4) | 1);
  for (let i = litStart; i < endPos; i += 1) {
    out.push(target[i]);
  }
  litStart = -1;
}

while (pos < target.length) {
  // 1) Exact same-offset SourceRead
  let same = 0;
  while (pos + same < target.length && pos + same < source.length && target[pos + same] === source[pos + same]) {
    same += 1;
  }
  if (same >= 8) {
    flushLiteral(pos);
    encodeVarInt(((same - 1) * 4) | 0);
    pos += same;
    continue;
  }

  // 2) Repeated-byte RLE via TargetCopy (handles 0xFF/0x00 ROM padding)
  if (pos > 0 && target[pos] === target[pos - 1]) {
    let rle = 0;
    const val = target[pos - 1];
    while (pos + rle < target.length && target[pos + rle] === val) {
      rle += 1;
    }
    if (rle >= 12) {
      flushLiteral(pos);
      const wanted = pos - 1;
      const delta = wanted - targetRel;
      encodeVarInt(((rle - 1) * 4) | 3);
      encodeVarInt(delta < 0 ? ((-delta) * 2) | 1 : delta * 2);
      targetRel = wanted + rle;
      pos += rle;
      continue;
    }
  }

  // 3) Hash-indexed SourceCopy (matches shifted assets/tables/maps/audio)
  if (pos + BLOCK <= target.length) {
    const srcCandidate = hashTable[hash16(target, pos)];
    if (srcCandidate >= 0) {
      let matchLen = 0;
      const maxLen = Math.min(target.length - pos, source.length - srcCandidate);
      while (matchLen < maxLen && target[pos + matchLen] === source[srcCandidate + matchLen]) {
        matchLen += 1;
      }
      if (matchLen >= BLOCK) {
        flushLiteral(pos);
        const delta = srcCandidate - sourceRel;
        encodeVarInt(((matchLen - 1) * 4) | 2);
        encodeVarInt(delta < 0 ? ((-delta) * 2) | 1 : delta * 2);
        sourceRel = srcCandidate + matchLen;
        pos += matchLen;
        continue;
      }
    }
  }

  if (litStart < 0) litStart = pos;
  pos += 1;
}
flushLiteral(target.length);

function pushU32(val) {
  out.push(val & 0xff, (val >>> 8) & 0xff, (val >>> 16) & 0xff, (val >>> 24) & 0xff);
}
pushU32(crc32(source));
pushU32(crc32(target));

const patch = new Uint8Array(out.length + 4);
patch.set(out, 0);
const patchCrc = crc32(patch.subarray(0, out.length));
patch[out.length] = patchCrc & 0xff;
patch[out.length + 1] = (patchCrc >>> 8) & 0xff;
patch[out.length + 2] = (patchCrc >>> 16) & 0xff;
patch[out.length + 3] = (patchCrc >>> 24) & 0xff;

// Verify round-trip byte-for-byte before writing!
const rebuilt = applyBpsPatch(source, patch, { verifySourceCrc: true });
if (rebuilt.length !== target.length || crc32(rebuilt) !== crc32(target)) {
  throw new Error('BPS round-trip verification failed!');
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, patch);
console.log(`[BPS] OK! Gerado ${outPath} (${(patch.length / 1024).toFixed(1)} KB), round-trip verificado 100%!`);
