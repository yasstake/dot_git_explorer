// What each change since the snapshot means: which commit a branch moved to, which entries of the
// index changed, what kind of object was added, ... No VS Code dependency.
import * as fs from 'fs';
import * as path from 'path';
import { hashLengthFor, isIndexFile, isLooseObject, isPackFile, isRefFile, isReflog } from './gitDir';
import { DISK, FileSource } from './git/fileSource';
import { T } from './git/i18n';
import { IndexEntry, parseIndex } from './git/indexFile';
import { isOid, oidFromLoosePath } from './git/objects';
import { listPacks } from './git/packFile';
import { parsePackIndex } from './git/packIndex';
import { parsePackedRefs } from './git/refs';
import { parseReflog } from './git/reflog';
import { describeObject, locateObject } from './git/store';
import { neverChanges } from './savedContents';
import type { SnapshotDiff } from './snapshot';

/** Lines listed under one file at most. */
const MAX_LINES = 20;
/** Objects described at most (a fetch or gc can touch thousands). */
const MAX_OBJECTS = 300;
/** Larger text files are not compared line by line. */
const MAX_TEXT = 256 * 1024;

/** Notes for the changed files of one git dir, by path relative to it. Files without a note are left out. */
export async function changeNotes(gitDir: string, diff: SnapshotDiff, before: FileSource, now: FileSource = DISK): Promise<Map<string, string[]>> {
  const notes = new Map<string, string[]>();
  const hashLength = await hashLengthFor(gitDir);
  const packs = await listPacks(gitDir);
  let objectsLeft = MAX_OBJECTS;
  const added = new Set(diff.added);
  const deleted = new Set(diff.deleted);

  const describe = async (oid: string): Promise<string> => {
    const d = await describeObject(gitDir, oid, hashLength, packs).catch(() => ({} as { type?: string; summary?: string }));
    return d.type ? `${oid}  ${d.type}  ${d.summary ?? ''}`.trimEnd() : T`${oid}  (not found)`;
  };
  const refValue = async (data: Buffer | undefined): Promise<string> => {
    const text = data?.toString('utf8').split('\n')[0].trim();
    return text === undefined ? T`(no file)` : isOid(text) ? describe(text) : text;
  };

  const all = [...diff.added, ...diff.modified, ...diff.deleted];
  for (const rel of all) {
    const file = path.join(gitDir, ...rel.split('/'));
    try {
      if (isLooseObject(rel)) {
        if (objectsLeft-- <= 0) {
          continue;
        }
        const oid = oidFromLoosePath(file)!;
        if (!deleted.has(rel)) {
          notes.set(rel, [await describe(oid)]);
          continue;
        }
        const loc = await locateObject(gitDir, oid, hashLength, packs);
        notes.set(rel, [!loc ? T`${oid}  no longer in the repository`
          : loc.kind === 'packed' ? T`${oid}  now stored in ${path.basename(loc.packPath)}` : T`${oid}  still stored in ${loc.path}`]);
        continue;
      }
      if (isPackFile(rel) && added.has(rel)) {
        const idx = parsePackIndex(await fs.promises.readFile(file.replace(/\.pack$/, '.idx')), hashLength);
        notes.set(rel, [T`${idx.objectCount} object(s) in this pack`]);
        continue;
      }
      if (neverChanges(rel)) {
        continue;
      }
      const existed = !added.has(rel);
      const exists = !deleted.has(rel);
      const a = existed ? await before.read(file) : undefined;
      const b = exists ? await now.read(file) : undefined;
      if (a && b && a.equals(b)) {
        notes.set(rel, [T`rewritten with the same contents`]);
      } else if (rel === 'packed-refs') {
        notes.set(rel, packedRefNotes(a, b));
      } else if (isIndexFile(rel)) {
        notes.set(rel, indexNotes(a, b, hashLength));
      } else if (isReflog(rel)) {
        notes.set(rel, reflogNotes(a, b));
      } else if (isRefFile(rel) && !/(^|\/)FETCH_HEAD$/.test(rel)) {
        notes.set(rel, [T`before  ${await refValue(a)}`, T`now     ${await refValue(b)}`]);
      } else {
        const lines = textNotes(a, b);
        if (lines.length) {
          notes.set(rel, lines);
        }
      }
    } catch {
      // Not remembered (too large) or not decodable: listed without a note.
    }
  }
  return notes;
}

function limited(lines: string[]): string[] {
  return lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES), T`... and ${lines.length - MAX_LINES} more`] : lines;
}

/** Added (+), removed (-) and changed (~) keys of two maps. */
function mapNotes(a: Map<string, string>, b: Map<string, string>): string[] {
  const out: string[] = [];
  for (const k of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const was = a.get(k);
    const is = b.get(k);
    if (was === undefined) {
      out.push(`+ ${k}  ${is}`);
    } else if (is === undefined) {
      out.push(`- ${k}  ${was}`);
    } else if (was !== is) {
      out.push(`~ ${k}  ${was} -> ${is}`);
    }
  }
  return out;
}

function packedRefNotes(a?: Buffer, b?: Buffer): string[] {
  const refs = (buf?: Buffer) => new Map(parsePackedRefs(buf?.toString('utf8') ?? '').map((r) => [r.name, r.oid ?? '']));
  return limited(mapNotes(refs(a), refs(b)));
}

function indexNotes(a: Buffer | undefined, b: Buffer | undefined, hashLength: number): string[] {
  const entries = (buf?: Buffer) => new Map((buf ? parseIndex(buf, hashLength).entries : []).map((e: IndexEntry) =>
    [e.stage ? `${e.path} (${T`stage ${e.stage}`})` : e.path, `${e.mode.toString(8)} ${e.oid}`]));
  const lines = mapNotes(entries(a), entries(b));
  return lines.length ? limited(lines) : [T`same entries; only file times, flags or extensions changed`];
}

function reflogNotes(a?: Buffer, b?: Buffer): string[] {
  const old = a ?? Buffer.alloc(0);
  if (!b) {
    return [];
  }
  if (!b.subarray(0, old.length).equals(old)) {
    const count = (buf: Buffer) => parseReflog(buf, '').entries.length;
    return [T`rewritten: ${count(old)} -> ${count(b)} entries`];
  }
  return limited(parseReflog(b.subarray(old.length), '').entries.map((e) => (e.malformed ? `+ ${e.raw}` : `+ ${e.newOid}  ${e.message}`)));
}

/** Lines only in one of the two versions (each counted as often as it occurs), without their positions. */
function textNotes(a?: Buffer, b?: Buffer): string[] {
  for (const buf of [a, b]) {
    if (buf && (buf.length > MAX_TEXT || buf.includes(0))) {
      return [];
    }
  }
  const lines = (buf?: Buffer) => (buf?.toString('utf8') ?? '').split('\n').filter((l) => l.trim());
  const only = (x: string[], y: string[]) => {
    const counts = new Map<string, number>();
    y.forEach((l) => counts.set(l, (counts.get(l) ?? 0) + 1));
    return x.filter((l) => {
      const n = counts.get(l) ?? 0;
      counts.set(l, n - 1);
      return n <= 0;
    });
  };
  const old = lines(a);
  const cur = lines(b);
  return limited([...only(old, cur).map((l) => `- ${l}`), ...only(cur, old).map((l) => `+ ${l}`)]);
}
