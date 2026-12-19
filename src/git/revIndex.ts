// Decode reverse index files (.git/objects/pack/pack-*.rev and multi-pack-index-*.rev) and render
// them as text without hiding or changing any value. No VS Code dependency.
//
// Layout: "RIDX" <version: 4> <hash id: 4> <N × 4-byte index positions, in pack order>
//         <pack (or MIDX) checksum> <checksum of this file>
// Format reference: https://git-scm.com/docs/gitformat-pack (pack-*.rev files)

import { createHash } from 'crypto';
import { hex } from './looseObjectFile';

export interface RevIndex {
  fileSize: number;
  signature: string;
  version: number;
  hashId: number;
  hashLength: number;
  /** positions[k] = position (in .idx / MIDX id order) of the k-th object in pack order. */
  positions: number[];
  positionsOffset: number;
  packChecksum: string;
  packChecksumOffset: number;
  checksum: string;
  checksumOffset: number;
  computedChecksum: string;
  checksumOk: boolean;
  warnings: string[];
}

export class RevIndexParseError extends Error {}

export function parseRevIndex(buf: Buffer): RevIndex {
  if (buf.length < 12) {
    throw new RevIndexParseError(`file is too short (${buf.length} bytes)`);
  }
  const signature = buf.toString('latin1', 0, 4);
  if (signature !== 'RIDX') {
    throw new RevIndexParseError(`not a reverse index: signature is "${signature}", expected "RIDX"`);
  }
  const version = buf.readUInt32BE(4);
  const hashId = buf.readUInt32BE(8);
  const hashLength = hashId === 2 ? 32 : 20;
  const warnings: string[] = [];
  if (version !== 1) {
    warnings.push(`unknown version ${version}`);
  }
  const body = buf.length - 12 - 2 * hashLength;
  if (body < 0 || body % 4 !== 0) {
    throw new RevIndexParseError(`file size ${buf.length} does not fit 12 + 4×N + 2×${hashLength} bytes`);
  }
  const positions: number[] = [];
  for (let i = 0; i < body / 4; i++) {
    positions.push(buf.readUInt32BE(12 + i * 4));
  }
  const seen = new Set(positions);
  if (seen.size !== positions.length || positions.some((p) => p >= positions.length)) {
    warnings.push('positions are not a permutation of 0..N-1');
  }
  const packChecksumOffset = 12 + body;
  const checksumOffset = packChecksumOffset + hashLength;
  const computedChecksum = createHash(hashLength === 32 ? 'sha256' : 'sha1').update(buf.subarray(0, checksumOffset)).digest('hex');
  const checksum = buf.toString('hex', checksumOffset);
  return {
    fileSize: buf.length, signature, version, hashId, hashLength, positions, positionsOffset: 12,
    packChecksum: buf.toString('hex', packChecksumOffset, checksumOffset), packChecksumOffset,
    checksum, checksumOffset, computedChecksum, checksumOk: checksum === computedChecksum, warnings,
  };
}

export interface FormatRevIndexOptions {
  /** Object ids in .idx / MIDX order, to name each position. */
  oids?: string[];
  /** Offsets (in the pack) in .idx order, to show and check the pack order. */
  offsets?: number[];
  /** For multi-pack reverse indexes: pack id of each object in MIDX order, and pack names. */
  packIds?: number[];
  packNames?: string[];
  /** "the .idx" or "the multi-pack-index": where the positions point. */
  indexName?: string;
  maxRows?: number;
}

export function formatRevIndex(r: RevIndex, opts: FormatRevIndexOptions = {}): string {
  const L: string[] = [];
  const max = opts.maxRows ?? 20000;
  const n = r.positions.length;
  const rule = '='.repeat(78);
  const at = (off: number) => `@${hex(off, 8)}`;
  const indexName = opts.indexName ?? 'the .idx';
  let orderOk: boolean | undefined;
  if (opts.offsets && opts.offsets.length === n) {
    orderOk = true;
    for (let k = 1; k < n; k++) {
      const a = r.positions[k - 1], b = r.positions[k];
      const pa = opts.packIds?.[a] ?? 0, pb = opts.packIds?.[b] ?? 0;
      if (pa > pb || (pa === pb && opts.offsets[a] >= opts.offsets[b])) {
        orderOk = false;
        break;
      }
    }
  }
  const describe = (pos: number) => {
    const parts: string[] = [];
    if (opts.oids?.[pos]) {
      parts.push(opts.oids[pos]);
    }
    if (opts.packIds) {
      parts.push(`pack #${opts.packIds[pos]}${opts.packNames?.[opts.packIds[pos]] ? ` ${opts.packNames[opts.packIds[pos]]}` : ''}`);
    }
    if (opts.offsets?.[pos] !== undefined) {
      parts.push(`offset ${opts.offsets[pos]}`);
    }
    return parts.join(', ');
  };

  L.push('# Git reverse index (.rev) — decoded view');
  L.push('# This view has two parts:');
  L.push(`#   PART 1  SUMMARY      one row per object in pack order, joined with ${indexName} (made by this viewer)`);
  L.push('#   PART 2  FILE LAYOUT  every byte region of the file, in file order');
  L.push('');

  L.push(rule);
  L.push('PART 1  SUMMARY  (made by this viewer)');
  L.push(rule);
  L.push(`version ${r.version}, ${r.hashLength === 32 ? 'SHA-256' : 'SHA-1'}, ${n} objects, checksum ${r.checksumOk ? 'OK' : 'NOT OK'}` +
    (orderOk === undefined ? '' : `, pack order ${orderOk ? 'OK (offsets increase)' : 'NOT OK'}`));
  if (!opts.oids) {
    L.push(`(${indexName} was not found or does not match, so positions are not named)`);
  }
  for (const w of r.warnings) {
    L.push(`WARNING      ${w}`);
  }
  L.push('');
  L.push(`#   pack order k -> position in ${indexName} : object`);
  for (let k = 0; k < Math.min(n, max); k++) {
    L.push(`${`[${k}]`.padStart(9)} -> ${String(r.positions[k]).padStart(7)} : ${describe(r.positions[k])}`);
  }
  if (n > max) {
    L.push(`... (${n - max} more rows not shown)`);
  }
  L.push('');
  L.push('');

  L.push(rule);
  L.push('PART 2  FILE LAYOUT  (everything stored in the file, in byte order)');
  L.push('#   @0x... = byte offset from the start of the file');
  L.push(rule);
  L.push('');
  L.push(`## Header  ${at(0)}, 12 bytes`);
  L.push(`signature    ${r.signature}`);
  L.push(`version      ${r.version}`);
  L.push(`hash id      ${r.hashId} (${r.hashId === 2 ? 'SHA-256' : r.hashId === 1 ? 'SHA-1' : 'unknown'})`);
  L.push('');
  L.push(`## Positions  ${at(r.positionsOffset)}, ${n} × 4 bytes  (k-th object in pack order -> its position in ${indexName})`);
  for (let k = 0; k < Math.min(n, max); k++) {
    L.push(`${at(r.positionsOffset + k * 4)}  [${k}] ${r.positions[k]}`);
  }
  if (n > max) {
    L.push(`... (${n - max} more rows not shown)`);
  }
  L.push('');
  L.push(`## Pack checksum  ${at(r.packChecksumOffset)}, ${r.hashLength} bytes`);
  L.push(`stored       ${r.packChecksum}  (checksum of the pack / multi-pack-index this file belongs to)`);
  L.push('');
  L.push(`## Checksum  ${at(r.checksumOffset)}, ${r.hashLength} bytes`);
  L.push(`stored       ${r.checksum}`);
  L.push(`computed     ${r.computedChecksum}  (${r.hashLength === 32 ? 'SHA-256' : 'SHA-1'} of all preceding bytes)`);
  L.push(`result       ${r.checksumOk ? 'OK' : 'MISMATCH'}`);
  L.push('');
  return L.join('\n');
}
