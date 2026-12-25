// The decoded text of a file that git rewrites (index, refs, reflogs, commit-graph, config, ...),
// read from the disk or from a snapshot. No VS Code dependency.
import * as path from 'path';
import { hashLengthFor, isCommitGraph, isIndexFile, isMtimes, isMultiPackIndex, isRefFile, isReflog } from './gitDir';
import { formatCommitGraph, parseCommitGraph } from './git/commitGraph';
import { DISK, FileSource } from './git/fileSource';
import { hexdump } from './git/format';
import { pathInGitDir, refOfFile } from './git/gitPaths';
import { formatIndex, parseIndex } from './git/indexFile';
import { formatMultiPackIndex, parseMultiPackIndex } from './git/multiPackIndex';
import { listPacks } from './git/packFile';
import { formatRefFile, ObjectInfo, parseRefFile } from './git/refFile';
import { formatReflog, parseReflog, refNameFromLogPath } from './git/reflog';
import { resolveRefChain } from './git/refs';
import { stateFileSpec } from './git/stateFiles';
import { describeObject } from './git/store';
import { renderStateFile } from './stateRender';

/** Objects described in a summary at most (packed-refs can list thousands of refs). */
const MAX_DESCRIBED = 500;

/** Bytes of an unknown binary file shown as a hex dump. */
const MAX_HEXDUMP = 64 * 1024;

export async function renderRefFile(gitDir: string, filePath: string, files: FileSource = DISK): Promise<string> {
  const { name, gitDir: refGitDir } = await refOfFile(gitDir, filePath);
  const r = parseRefFile(await files.read(filePath), name);
  const single = name !== 'packed-refs' && name !== 'FETCH_HEAD' && r.lines.filter((l) => l.kind === 'oid').length <= 1;
  const chain = single ? await resolveRefChain(refGitDir, name, files) : undefined;
  const oids = new Set<string>();
  for (const l of r.lines) {
    if (l.oid) {
      oids.add(l.oid);
    }
  }
  const last = chain?.steps[chain.steps.length - 1];
  if (last?.oid) {
    oids.add(last.oid);
  }
  const hashLength = await hashLengthFor(gitDir);
  const packs = await listPacks(gitDir);
  const objects = new Map<string, ObjectInfo>();
  for (const oid of [...oids].slice(0, MAX_DESCRIBED)) {
    objects.set(oid, await describeObject(gitDir, oid, hashLength, packs).catch(() => ({})));
  }
  return formatRefFile(r, { chain, objects });
}

export async function renderCommitGraph(filePath: string, files: FileSource = DISK): Promise<string> {
  const g = parseCommitGraph(await files.read(filePath));
  // A split graph names its base graphs; read their commit ids so parent positions can be named.
  let baseOids: string[] | undefined;
  if (g.baseGraphs.length) {
    try {
      baseOids = [];
      for (const b of g.baseGraphs) {
        baseOids.push(...parseCommitGraph(await files.read(path.join(path.dirname(filePath), `graph-${b}.graph`))).oids);
      }
    } catch {
      baseOids = undefined;
    }
  }
  return formatCommitGraph(g, { baseOids });
}

/** Any file that is not an object or a pack, decoded the way its own view shows it. */
export async function renderFile(gitDir: string, filePath: string, files: FileSource = DISK): Promise<string> {
  const rel = await pathInGitDir(gitDir, filePath);
  if (isIndexFile(rel)) {
    return formatIndex(parseIndex(await files.read(filePath), await hashLengthFor(gitDir)));
  }
  if (isRefFile(rel)) {
    return renderRefFile(gitDir, filePath, files);
  }
  if (isReflog(rel)) {
    return formatReflog(parseReflog(await files.read(filePath), refNameFromLogPath(rel)));
  }
  if (isCommitGraph(rel)) {
    return renderCommitGraph(filePath, files);
  }
  if (isMultiPackIndex(rel)) {
    return formatMultiPackIndex(parseMultiPackIndex(await files.read(filePath)));
  }
  if (stateFileSpec(rel) || isMtimes(rel)) {
    return renderStateFile(gitDir, filePath, files);
  }
  const data = await files.read(filePath);
  return data.includes(0) ? hexdump(data.subarray(0, MAX_HEXDUMP)) + '\n' : data.toString('utf8');
}
