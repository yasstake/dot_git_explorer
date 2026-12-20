import { T } from './i18n';
// EWAH compressed bitmaps as stored in .bitmap files. No VS Code dependency.
//
// Layout: <bit size: 4> <word count: 4> <words: 8 each> <position of the last run-length word: 4>
// Each run-length word (RLW) holds: bit 0 = running bit, bits 1-32 = run length (in 64-bit words),
// bits 33-63 = number of literal words that follow it.
// Format reference: https://git-scm.com/docs/bitmap-format

export interface EwahRun {
  /** Index of the RLW in the word array. */
  wordIndex: number;
  runningBit: 0 | 1;
  runLength: number;
  literalCount: number;
  /** Literal words that follow, as 16-hex-digit strings. */
  literals: bigint[];
}

export interface Ewah {
  /** Offset of the bitmap in the file. */
  offset: number;
  /** Bytes used in the file. */
  length: number;
  bitSize: number;
  wordCount: number;
  rlwPosition: number;
  runs: EwahRun[];
  /** Decoded bits (bit i set = object at position i). */
  bits: Uint8Array;
  warnings: string[];
}

export class EwahError extends Error {}

export function parseEwah(buf: Buffer, offset: number): Ewah {
  if (offset + 8 > buf.length) {
    throw new EwahError(`EWAH bitmap at offset ${offset} is past the end of the file`);
  }
  const bitSize = buf.readUInt32BE(offset);
  const wordCount = buf.readUInt32BE(offset + 4);
  const wordsAt = offset + 8;
  const end = wordsAt + wordCount * 8 + 4;
  if (end > buf.length) {
    throw new EwahError(`EWAH bitmap at offset ${offset} (${wordCount} words) runs past the end of the file`);
  }
  const words: bigint[] = [];
  for (let i = 0; i < wordCount; i++) {
    words.push(buf.readBigUInt64BE(wordsAt + i * 8));
  }
  const rlwPosition = buf.readUInt32BE(wordsAt + wordCount * 8);
  const warnings: string[] = [];
  const bits = new Uint8Array(Math.ceil(bitSize / 8));
  const setBit = (i: number) => {
    if (i < bitSize) {
      bits[i >> 3] |= 1 << (i & 7);
    }
  };
  const runs: EwahRun[] = [];
  let w = 0;
  let pos = 0; // bit position
  while (w < words.length) {
    const rlw = words[w];
    const runningBit = Number(rlw & 1n) as 0 | 1;
    const runLength = Number((rlw >> 1n) & 0xffffffffn);
    const literalCount = Number(rlw >> 33n);
    const run: EwahRun = { wordIndex: w, runningBit, runLength, literalCount, literals: [] };
    if (runningBit) {
      for (let i = 0; i < runLength * 64; i++) {
        setBit(pos + i);
      }
    }
    pos += runLength * 64;
    for (let k = 0; k < literalCount; k++) {
      const lit = words[w + 1 + k];
      if (lit === undefined) {
        warnings.push(T`RLW at word ${w} announces ${literalCount} literal words, only ${words.length - w - 1} follow`);
        break;
      }
      run.literals.push(lit);
      for (let b = 0; b < 64; b++) {
        if ((lit >> BigInt(b)) & 1n) {
          setBit(pos + b);
        }
      }
      pos += 64;
    }
    runs.push(run);
    w += 1 + literalCount;
  }
  if (runs.length && runs[runs.length - 1].wordIndex !== rlwPosition) {
    warnings.push(T`last RLW is word ${runs[runs.length - 1].wordIndex}, header says ${rlwPosition}`);
  }
  return { offset, length: end - offset, bitSize, wordCount, rlwPosition, runs, bits, warnings };
}

export function bitCount(bits: Uint8Array): number {
  let n = 0;
  for (const b of bits) {
    let x = b;
    while (x) {
      n += x & 1;
      x >>= 1;
    }
  }
  return n;
}

export function xorBits(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.max(a.length, b.length));
  for (let i = 0; i < out.length; i++) {
    out[i] = (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return out;
}

export function setBits(bits: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 0; i < bits.length * 8; i++) {
    if (bits[i >> 3] & (1 << (i & 7))) {
      out.push(i);
    }
  }
  return out;
}

/**
 * The stored words of a bitmap, one line per run-length word and literal word, with file offsets
 * (e.offset must be the offset of the bitmap in the file shown).
 */
export function ewahLines(e: Ewah, prefix: string, maxRuns: number): string[] {
  const L: string[] = [];
  const hex = (n: number) => '0x' + n.toString(16).padStart(8, '0');
  L.push(T`${prefix}bit size ${e.bitSize}, ${e.wordCount} word(s), last RLW at word ${e.rlwPosition}, ${bitCount(e.bits)} bit(s) set`);
  const wordAt = (w: number) => `@${hex(e.offset + 8 + w * 8)}`;
  e.runs.slice(0, maxRuns).forEach((r) => {
    L.push(T`${prefix}${wordAt(r.wordIndex)}  RLW  running bit ${r.runningBit} × ${r.runLength} word(s), then ${r.literalCount} literal word(s)`);
    r.literals.forEach((lit, k) => L.push(T`${prefix}${wordAt(r.wordIndex + 1 + k)}  literal ${lit.toString(16).padStart(16, '0')}`));
  });
  if (e.runs.length > maxRuns) {
    L.push(T`${prefix}... (${e.runs.length - maxRuns} more run(s) not shown)`);
  }
  return L;
}
