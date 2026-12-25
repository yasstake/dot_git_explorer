// Render any small file of a git dir (state files and .mtimes) as a decoded text view.
// No VS Code dependency, so tests can call it.
import { T } from './git/i18n';
import * as fs from 'fs';
import * as path from 'path';
import { parseConfig } from './git/configFile';
import { DISK, FileSource } from './git/fileSource';
import { commonDirOf } from './git/gitPaths';
import { formatMtimes, parseMtimes } from './git/mtimesFile';
import { listPacks } from './git/packFile';
import { parsePackIndex } from './git/packIndex';
import { candidateOids, decodeStateFile, formatSpecialFile, formatStateDoc, StateContext } from './git/stateFiles';
import { describeObject, resolveAbbrevs } from './git/store';
import { hashLengthFor, isMtimes } from './gitDir';

/** Objects described at most per view. */
const MAX_DESCRIBED = 500;

/** Decode one file of the git dir as text (no VS Code dependency, used by tests too). */
export async function renderStateFile(gitDir: string, filePath: string, files: FileSource = DISK): Promise<string> {
  const rel = path.relative(gitDir, filePath);
  if (files === DISK) {
    const st = await fs.promises.lstat(filePath);
    if (!st.isFile() && !st.isSymbolicLink()) {
      // A socket (fsmonitor--daemon.ipc) or FIFO: reading it would block or fail, and it holds nothing.
      return formatSpecialFile(rel, st.isSocket() ? 'socket' : st.isFIFO() ? 'fifo' : 'other');
    }
  }
  const buf = await files.read(filePath);
  const hashLength = await hashLengthFor(gitDir);
  if (isMtimes(rel)) {
    const base = filePath.replace(/\.mtimes$/, '');
    const idx = await fs.promises.readFile(`${base}.idx`).then((b) => parsePackIndex(b, hashLength), () => undefined);
    const pack = await fs.promises.open(`${base}.pack`, 'r').catch(() => undefined);
    let packChecksum: string | undefined;
    if (pack) {
      const { size } = await pack.stat();
      const tail = Buffer.alloc(hashLength);
      await pack.read(tail, 0, hashLength, size - hashLength);
      await pack.close();
      packChecksum = tail.toString('hex');
    }
    return formatMtimes(parseMtimes(buf, idx?.objectCount), { name: rel, oids: idx?.oids, packChecksum });
  }
  const ctx: StateContext = { fileDir: path.dirname(filePath), hexLength: hashLength * 2 };
  ctx.mode = await files.mode(filePath);
  try {
    const cfg = parseConfig(await files.read(path.join(await commonDirOf(gitDir), 'config')));
    const cc = cfg.entries.filter((e) => e.fullKey === 'core.commentchar' || e.fullKey === 'core.commentstring').pop()?.value;
    if (cc && cc !== 'auto') {
      ctx.commentChar = cc;
    }
  } catch {
    // no config: defaults
  }
  const { full, abbrev } = candidateOids(buf);
  const packs = await listPacks(gitDir);
  ctx.abbrev = abbrev.length ? await resolveAbbrevs(gitDir, abbrev, hashLength) : new Map();
  ctx.objects = new Map();
  for (const oid of [...new Set([...full, ...ctx.abbrev.values()])].slice(0, MAX_DESCRIBED)) {
    ctx.objects.set(oid, await describeObject(gitDir, oid, hashLength, packs).catch(() => ({})));
  }
  const doc = decodeStateFile(rel, buf, ctx);
  if (!doc) {
    return T`${rel}: no decoded view for this file.` + '\n';
  }
  return formatStateDoc(doc, { name: rel.split(path.sep).join('/') });
}
