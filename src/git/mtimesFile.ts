// Decode .mtimes files (cruft packs): the last-modified time of every object of a pack, so that
// `git gc` can expire unreachable objects by age even after packing them. No VS Code dependency.
//
// Format: https://git-scm.com/docs/gitformat-pack#_cruft_packs
//   4-byte magic "MTME", 4-byte version (1), 4-byte hash id (1 = SHA-1, 2 = SHA-256),
//   one 4-byte mtime per object in .idx order (sorted by object id),
//   pack checksum, then a checksum of all of the above.

import { T } from './i18n';
import * as crypto from 'crypto';

export interface MtimesFile {
  fileSize: number;
  magic: string;
  version: number;
  hashId: number;
  hashLength: number;
  mtimes: number[];
  mtimesOffset: number;
  packChecksum: string;
  packChecksumOffset: number;
  checksum: string;
  checksumOffset: number;
  checksumOk: boolean;
  warnings: string[];
}

/** @param objectCount number of objects in the pack (from its .idx); guessed from the size if not given */
export function parseMtimes(buf: Buffer, objectCount?: number): MtimesFile {
  if (buf.length < 12) {
    throw new Error(`file too short for an .mtimes header (${buf.length} bytes)`);
  }
  const warnings: string[] = [];
  const magic = buf.toString('latin1', 0, 4);
  if (magic !== 'MTME') {
    warnings.push(T`magic is "${magic}", expected "MTME"`);
  }
  const version = buf.readUInt32BE(4);
  const hashId = buf.readUInt32BE(8);
  const hashLength = hashId === 2 ? 32 : 20;
  if (version !== 1) {
    warnings.push(T`unknown version ${version}`);
  }
  if (hashId !== 1 && hashId !== 2) {
    warnings.push(T`unknown hash id ${hashId}`);
  }
  const room = Math.floor((buf.length - 12 - 2 * hashLength) / 4);
  const n = objectCount ?? Math.max(0, room);
  if (objectCount !== undefined && objectCount !== room) {
    warnings.push(T`the .idx lists ${objectCount} objects but the file has room for ${room} mtimes`);
  }
  const mtimes: number[] = [];
  for (let i = 0; i < n && 12 + i * 4 + 4 <= buf.length; i++) {
    mtimes.push(buf.readUInt32BE(12 + i * 4));
  }
  const packChecksumOffset = 12 + n * 4;
  const checksumOffset = packChecksumOffset + hashLength;
  const packChecksum = buf.toString('hex', packChecksumOffset, checksumOffset);
  const checksum = buf.toString('hex', checksumOffset, checksumOffset + hashLength);
  const computed = crypto.createHash(hashLength === 32 ? 'sha256' : 'sha1').update(buf.subarray(0, checksumOffset)).digest('hex');
  if (checksumOffset + hashLength !== buf.length) {
    warnings.push(T`file size ${buf.length} does not match the expected ${checksumOffset + hashLength}`);
  }
  return {
    fileSize: buf.length, magic, version, hashId, hashLength, mtimes, mtimesOffset: 12,
    packChecksum, packChecksumOffset, checksum, checksumOffset, checksumOk: computed === checksum, warnings,
  };
}

const date = (t: number) => new Date(t * 1000).toISOString().replace('.000Z', 'Z');

/**
 * @param oids object ids of the pack in .idx order (sorted), to label each mtime
 * @param packChecksum checksum at the end of the .pack, to check it matches
 */
export function formatMtimes(m: MtimesFile, opts: { name?: string; oids?: string[]; packChecksum?: string; maxRows?: number } = {}): string {
  const L: string[] = [];
  const rule = '='.repeat(78);
  const at = (n: number) => `@0x${n.toString(16).padStart(8, '0')}`;
  const max = opts.maxRows ?? 20000;
  L.push(T`# Cruft pack mtimes${opts.name ? ` (${opts.name})` : ''} — decoded view`);
  L.push(T`# This view has two parts:`);
  L.push(T`#   PART 1  SUMMARY      what the file means (made by this viewer, not stored in the file)`);
  L.push(T`#   PART 2  FILE LAYOUT  every field of the file, in byte order`);
  L.push('');
  L.push(rule);
  L.push(T`PART 1  SUMMARY  (made by this viewer)`);
  L.push(rule);
  L.push(T`A cruft pack holds unreachable objects. This file keeps the last-modified time of each of them,`);
  L.push(T`so that \`git gc --prune=<date>\` can still delete only the ones older than the cutoff.`);
  L.push(T`${m.mtimes.length} object(s), ${m.hashLength === 32 ? T`SHA-256` : T`SHA-1`}`);
  if (m.mtimes.length) {
    const sorted = [...m.mtimes].sort((a, b) => a - b);
    L.push(T`Oldest ${date(sorted[0])}, newest ${date(sorted[sorted.length - 1])}`);
  }
  L.push(T`Checksum ${m.checksumOk ? T`OK` : T`MISMATCH`}` +
    (opts.packChecksum ? T`; pack checksum ${opts.packChecksum === m.packChecksum ? T`matches the .pack` : T`does NOT match the .pack`}` : ''));
  for (const w of m.warnings) {
    L.push(T`WARNING: ${w}`);
  }
  L.push('');
  L.push('');
  L.push(rule);
  L.push(T`PART 2  FILE LAYOUT  (everything stored in the file, in byte order)`);
  L.push(T`#   @0x... = byte offset; numbers are big-endian`);
  L.push(rule);
  L.push('');
  L.push(T`${at(0)}  magic           "${m.magic}"`);
  L.push(T`${at(4)}  version         ${m.version}`);
  L.push(T`${at(8)}  hash id         ${m.hashId}  (${m.hashId === 1 ? T`SHA-1` : m.hashId === 2 ? T`SHA-256` : T`unknown`})`);
  L.push('');
  L.push(T`# mtimes: ${m.mtimes.length} x 4 bytes, seconds since 1970, in .idx order (sorted by object id)`);
  m.mtimes.slice(0, max).forEach((t, i) => {
    const oid = opts.oids?.[i];
    L.push(`${at(m.mtimesOffset + i * 4)}  [${String(i).padStart(5)}] ${String(t).padStart(10)}  (${date(t)}${oid ? T`, object ${oid}` : ''})`);
  });
  if (m.mtimes.length > max) {
    L.push(T`... (${m.mtimes.length - max} more not shown)`);
  }
  L.push('');
  L.push(T`${at(m.packChecksumOffset)}  pack checksum   ${m.packChecksum}  (checksum at the end of the .pack)`);
  L.push(T`${at(m.checksumOffset)}  checksum        ${m.checksum}  (${m.checksumOk ? T`OK` : T`MISMATCH`}: hash of everything above)`);
  L.push(T`(end of file at ${at(m.fileSize)})`);
  L.push('');
  return L.join('\n');
}
