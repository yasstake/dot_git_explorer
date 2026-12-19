// Decode ref files (HEAD, refs/..., packed-refs, FETCH_HEAD, ORIG_HEAD, ...) keeping the byte
// offset of every line, and render them with the object each ref points to.
// No VS Code dependency.
//
// Formats: https://git-scm.com/docs/gitrepository-layout

import { T } from './i18n';
import { rawTextIntro, rawTextSection } from './rawText';
import { hex } from './looseObjectFile';
import { RefStep } from './refs';

export type RefLineKind =
  | 'symbolic'      // "ref: refs/heads/main"
  | 'oid'           // "<oid>" (loose ref)
  | 'packed'        // "<oid> <refname>" (packed-refs)
  | 'peeled'        // "^<oid>" (packed-refs: what the annotated tag above points to)
  | 'header'        // "# pack-refs with: ..." (packed-refs)
  | 'fetch'         // "<oid>\t[not-for-merge]\t<description>" (FETCH_HEAD)
  | 'invalid';

export interface RefLine {
  offset: number;
  length: number;
  raw: string;
  hasNewline: boolean;
  kind: RefLineKind;
  oid?: string;
  /** symbolic: target ref; packed: ref name. */
  ref?: string;
  /** packed-refs header traits; FETCH_HEAD description. */
  text?: string;
  notForMerge?: boolean;
}

export interface RefFile {
  fileSize: number;
  /** The stored bytes, for the raw text section. */
  source?: Buffer;
  /** "HEAD", "refs/heads/main", "packed-refs", "FETCH_HEAD", ... */
  name: string;
  lines: RefLine[];
}

const OID = '(?:[0-9a-f]{40}|[0-9a-f]{64})';

export function parseRefFile(buf: Buffer, name: string): RefFile {
  const lines: RefLine[] = [];
  const isPacked = name === 'packed-refs';
  const isFetch = name === 'FETCH_HEAD';
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    const end = nl < 0 ? buf.length : nl;
    const raw = buf.toString('utf8', pos, end);
    const line: RefLine = { offset: pos, length: (nl < 0 ? end : end + 1) - pos, raw, hasNewline: nl >= 0, kind: 'invalid' };
    let m: RegExpExecArray | null;
    if (isPacked && raw.startsWith('#')) {
      line.kind = 'header';
      line.text = raw.replace(/^# pack-refs with:\s*/, '');
    } else if (isPacked && (m = new RegExp(`^\\^(${OID})$`).exec(raw))) {
      line.kind = 'peeled';
      line.oid = m[1];
    } else if (isPacked && (m = new RegExp(`^(${OID}) (\\S.*)$`).exec(raw))) {
      line.kind = 'packed';
      line.oid = m[1];
      line.ref = m[2];
    } else if (isFetch && (m = new RegExp(`^(${OID})\\t(not-for-merge)?\\t(.*)$`).exec(raw))) {
      line.kind = 'fetch';
      line.oid = m[1];
      line.notForMerge = m[2] !== undefined;
      line.text = m[3];
    } else if ((m = /^ref: (.+)$/.exec(raw))) {
      line.kind = 'symbolic';
      line.ref = m[1];
    } else if ((m = new RegExp(`^(${OID})$`).exec(raw))) {
      line.kind = 'oid';
      line.oid = m[1];
    }
    lines.push(line);
    pos = nl < 0 ? buf.length : nl + 1;
  }
  return { fileSize: buf.length, name, lines, source: buf };
}

/** What an object id turned out to be, for the summary. */
export interface ObjectInfo {
  type?: string;
  /** commit/tag: first line of the message; tag: also its target. */
  summary?: string;
  where?: 'loose' | 'packed';
}

export interface FormatRefFileOptions {
  /** How the ref in this file resolves (HEAD -> refs/heads/main -> oid). Only for single-ref files. */
  chain?: { steps: RefStep[]; missing?: string };
  /** Type and subject of the objects mentioned. */
  objects?: Map<string, ObjectInfo>;
  maxRows?: number;
}

function describeObject(oid: string, objects?: Map<string, ObjectInfo>): string {
  const o = objects?.get(oid);
  if (!o) {
    return '';
  }
  if (!o.type) {
    return T`  (object not found in this repository)`;
  }
  return `  (${o.type}${o.where ? `, ${o.where}` : ''}${o.summary ? `: ${o.summary}` : ''})`;
}

export function formatRefFile(r: RefFile, opts: FormatRefFileOptions = {}): string {
  const L: string[] = [];
  const max = opts.maxRows ?? 20000;
  const rule = '='.repeat(78);
  const at = (off: number) => `@${hex(off, 8)}`;
  const objects = opts.objects;

  L.push(T`# Git ref file ${r.name} — decoded view`);
  L.push(T`# This view has three parts:`);
  L.push(T`#   PART 1  SUMMARY      where the ref(s) lead, followed by this viewer (not stored in this file)`);
  L.push(T`#   PART 2  FILE LAYOUT  every line of the file, in file order, split into its fields`);
  L.push(rawTextIntro());
  L.push(T`# Object ids and ref names are links: follow them to the commit, then its tree and blobs.`);
  L.push('');

  L.push(rule);
  L.push(T`PART 1  SUMMARY  (made by this viewer)`);
  L.push(rule);
  if (opts.chain) {
    const { steps, missing } = opts.chain;
    steps.forEach((s, i) => {
      const value = s.symbolicTarget ? `ref: ${s.symbolicTarget}` : s.oid ?? T`(not an object id)`;
      L.push(`${i === 0 ? '' : '  -> '}${s.name}  [${s.source === 'loose' ? T`file` : T`packed-refs`}]  ${value}`);
    });
    const last = steps[steps.length - 1];
    if (missing) {
      L.push(T`  -> ${missing}  (does not exist yet${steps.length ? T`: e.g. a new repository with no commits` : ''})`);
    } else if (last?.oid) {
      L.push(`  => ${last.oid}${describeObject(last.oid, objects)}`);
    }
  }
  const oidLines = r.lines.filter((l) => l.kind === 'oid');
  if (!opts.chain && oidLines.length) {
    // MERGE_HEAD of an octopus merge: one commit per line.
    L.push(T`${oidLines.length} object id(s)${r.name === 'MERGE_HEAD' ? T` being merged into HEAD (one per branch merged)` : ''}:`);
    for (const l of oidLines) {
      L.push(`  ${l.oid}${describeObject(l.oid!, objects)}`);
    }
  }
  const packedRefs = r.lines.filter((l) => l.kind === 'packed');
  if (packedRefs.length) {
    L.push(T`${packedRefs.length} packed ref(s):`);
    r.lines.forEach((l, i) => {
      if (l.kind !== 'packed') {
        return;
      }
      const peeled = r.lines[i + 1]?.kind === 'peeled' ? r.lines[i + 1].oid : undefined;
      L.push(`  ${l.ref}`);
      L.push(`      ${l.oid}${describeObject(l.oid!, objects)}`);
      if (peeled) {
        L.push(T`      ^ ${peeled}${describeObject(peeled, objects)}  (the annotated tag points here)`);
      }
    });
  }
  const fetches = r.lines.filter((l) => l.kind === 'fetch');
  if (fetches.length) {
    L.push(T`${fetches.length} fetched ref(s); ${fetches.filter((f) => !f.notForMerge).length} marked for merge:`);
    for (const f of fetches) {
      L.push(`  ${f.oid}  ${f.notForMerge ? T`(not for merge)` : T`(for merge)   `}  ${f.text}${describeObject(f.oid!, objects)}`);
    }
  }
  const bad = r.lines.filter((l) => l.kind === 'invalid' && l.raw !== '');
  if (bad.length) {
    L.push(T`WARNING      ${bad.length} line(s) do not follow the format`);
  }
  L.push('');
  L.push('');

  L.push(rule);
  L.push(T`PART 2  FILE LAYOUT  (everything stored in the file, in byte order)`);
  L.push(T`#   @0x... = byte offset from the start of the file`);
  L.push(T`#   text in (parentheses) is an interpretation; everything else is the stored value`);
  L.push(rule);
  L.push('');
  r.lines.slice(0, max).forEach((l) => {
    const head = `${at(l.offset)}  `;
    switch (l.kind) {
      case 'symbolic':
        L.push(T`${head}ref: ${l.ref}   (symbolic ref: points to another ref)`);
        break;
      case 'oid':
        L.push(T`${head}${l.oid}   (object id)${describeObject(l.oid!, objects)}`);
        break;
      case 'header':
        L.push(T`${head}${l.raw}   (header; traits: ${l.text || T`none`})`);
        break;
      case 'packed':
        L.push(T`${head}${l.oid} ${l.ref}   (object id, space, ref name)`);
        break;
      case 'peeled':
        L.push(T`${head}^${l.oid}   (peeled: what the tag on the previous line points to)`);
        break;
      case 'fetch':
        L.push(T`${head}${l.oid}\\t${l.notForMerge ? T`not-for-merge` : ''}\\t${l.text}   (object id, TAB, merge flag, TAB, description)`);
        break;
      default:
        L.push(`${head}${JSON.stringify(l.raw)}   (${l.raw === '' ? T`empty line` : T`does not follow the format`})`);
    }
    if (!l.hasNewline) {
      L.push(T`            (no newline at the end of this line)`);
    }
  });
  if (r.lines.length > max) {
    L.push(T`... (${r.lines.length - max} more lines not shown)`);
  }
  L.push(T`(end of file at ${at(r.fileSize)})`);
  L.push(...rawTextSection(r.source));
  L.push('');
  return L.join('\n');
}
