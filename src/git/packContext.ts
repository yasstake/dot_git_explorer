// Find the .idx or multi-pack-index that a .rev / .bitmap file belongs to, so their positions
// can be named. No VS Code dependency.

import { T } from './i18n';
import * as fs from 'fs';
import * as path from 'path';
import { parseMultiPackIndex } from './multiPackIndex';
import { parsePackIndex } from './packIndex';
import { parseRevIndex } from './revIndex';

export interface PackContext {
  /** Object ids in .idx / MIDX id order. */
  oids: string[];
  /** Offsets in that order. */
  offsets: number[];
  /** Multi-pack only: pack id of each object, and pack names. */
  packIds?: number[];
  packNames?: string[];
  /** Object ids in pack order (bit k / rev row k). */
  packOrderOids: string[];
  indexName: string;
  /** Checksum of the pack or MIDX, to compare with the one stored in the .rev / .bitmap. */
  checksum: string;
  note?: string;
}

/** `filePath` is objects/pack/pack-<h>.(rev|bitmap) or objects/pack/multi-pack-index-<h>.(rev|bitmap). */
export async function loadPackContext(filePath: string, hashLength = 20): Promise<PackContext | undefined> {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const packMatch = /^(pack-[0-9a-f]+)\.(rev|bitmap)$/.exec(base);
  if (packMatch) {
    let idxBuf: Buffer;
    try {
      idxBuf = await fs.promises.readFile(path.join(dir, `${packMatch[1]}.idx`));
    } catch {
      return undefined;
    }
    const idx = parsePackIndex(idxBuf, hashLength);
    const order = idx.packOffsets.map((off, i) => ({ off, i })).sort((a, b) => a.off - b.off).map((x) => x.i);
    return {
      oids: idx.oids, offsets: idx.packOffsets, packOrderOids: order.map((i) => idx.oids[i]),
      indexName: `${packMatch[1]}.idx`, checksum: idx.packChecksum,
    };
  }
  const midxMatch = /^multi-pack-index-([0-9a-f]+)\.(rev|bitmap)$/.exec(base);
  if (!midxMatch) {
    return undefined;
  }
  let midxBuf: Buffer;
  try {
    midxBuf = await fs.promises.readFile(path.join(dir, 'multi-pack-index'));
  } catch {
    return undefined;
  }
  const m = parseMultiPackIndex(midxBuf);
  const ctx: PackContext = {
    oids: m.objects.map((o) => o.oid),
    offsets: m.objects.map((o) => o.offset),
    packIds: m.objects.map((o) => o.packId),
    packNames: m.packNames.map((p) => p.name),
    packOrderOids: [],
    indexName: T`the multi-pack-index`,
    checksum: m.checksum,
  };
  if (m.checksum !== midxMatch[1]) {
    ctx.note = T`the multi-pack-index checksum is ${m.checksum}, but this file is named for ${midxMatch[1]}`;
  }
  // Pseudo-pack order: from the RIDX chunk, else from the .rev file, else sorted by (pack, offset).
  let order = m.reverseIndex;
  if (!order) {
    try {
      order = parseRevIndex(await fs.promises.readFile(path.join(dir, `multi-pack-index-${midxMatch[1]}.rev`))).positions;
    } catch {
      order = m.objects.map((o, i) => ({ o, i })).sort((a, b) => a.o.packId - b.o.packId || a.o.offset - b.o.offset).map((x) => x.i);
      ctx.note = (ctx.note ? ctx.note + '; ' : '') + T`pack order guessed as (pack id, offset): no RIDX chunk or .rev file`;
    }
  }
  ctx.packOrderOids = order.map((i) => ctx.oids[i]);
  return ctx;
}
