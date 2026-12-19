import { T } from './i18n';
// The "chunk-based file format" shared by commit-graph and multi-pack-index:
// a table of (4-byte chunk id, 8-byte offset) rows ending with a terminating row whose id is 0.
// No VS Code dependency.
//
// Format reference: https://git-scm.com/docs/gitformat-chunk

export interface Chunk {
  id: string;
  /** Raw 4-byte id, for ids that are not printable. */
  rawId: number;
  /** Offset of the table row that describes this chunk. */
  rowOffset: number;
  offset: number;
  /** Up to the next chunk's offset (the terminating row gives the last chunk's end). */
  length: number;
}

export interface ChunkTable {
  offset: number;
  /** Rows including the terminating row. */
  rowCount: number;
  chunks: Chunk[];
  /** Offset stored in the terminating row (= end of the last chunk). */
  endOffset: number;
  terminatorRowOffset: number;
  warnings: string[];
}

export class ChunkFormatError extends Error {}

export function chunkIdName(raw: number): string {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(raw);
  return /^[\x20-\x7e]{4}$/.test(b.toString('latin1')) ? b.toString('latin1') : `0x${raw.toString(16).padStart(8, '0')}`;
}

/** Read `count` chunk rows (plus the terminating row) starting at `offset`. */
export function parseChunkTable(buf: Buffer, offset: number, count: number): ChunkTable {
  const rowsEnd = offset + (count + 1) * 12;
  if (rowsEnd > buf.length) {
    throw new ChunkFormatError(`chunk table at offset ${offset} with ${count} chunks runs past the end of the file`);
  }
  const warnings: string[] = [];
  const rows: { rawId: number; offset: number; rowOffset: number }[] = [];
  for (let i = 0; i <= count; i++) {
    const p = offset + i * 12;
    rows.push({ rawId: buf.readUInt32BE(p), offset: Number(buf.readBigUInt64BE(p + 4)), rowOffset: p });
  }
  const term = rows[count];
  if (term.rawId !== 0) {
    warnings.push(T`the terminating chunk row has id ${chunkIdName(term.rawId)}, expected 0`);
  }
  const chunks: Chunk[] = [];
  for (let i = 0; i < count; i++) {
    const r = rows[i];
    const length = rows[i + 1].offset - r.offset;
    if (length < 0 || r.offset > buf.length || rows[i + 1].offset > buf.length) {
      warnings.push(T`chunk ${chunkIdName(r.rawId)} has an invalid range ${r.offset}..${rows[i + 1].offset}`);
    }
    chunks.push({ id: chunkIdName(r.rawId), rawId: r.rawId, rowOffset: r.rowOffset, offset: r.offset, length: Math.max(0, length) });
  }
  return { offset, rowCount: count + 1, chunks, endOffset: term.offset, terminatorRowOffset: term.rowOffset, warnings };
}

export function findChunk(t: ChunkTable, id: string): Chunk | undefined {
  return t.chunks.find((c) => c.id === id);
}
