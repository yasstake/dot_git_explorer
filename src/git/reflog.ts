// Decode reflog files (.git/logs/HEAD, .git/logs/refs/...), keeping the byte offset of every
// line, and render them as text without hiding or changing any value. No VS Code dependency.
//
// Each line is: <old oid> SP <new oid> SP <name> SP <<email>> SP <timestamp> SP <tz> TAB <message> LF
// Format reference: https://git-scm.com/docs/git-update-ref#_logging_updates

import { T } from './i18n';
import { rawTextIntro, rawTextSection } from './rawText';
import { hex } from './looseObjectFile';

export interface ReflogEntry {
  /** Offset of the line in the file. */
  offset: number;
  /** Bytes of the line including its LF (if any). */
  length: number;
  /** The line as stored, without the LF. */
  raw: string;
  hasNewline: boolean;
  /** Set when the line does not follow the format; the other fields are then empty. */
  malformed?: string;
  oldOid: string;
  newOid: string;
  name: string;
  email: string;
  timestamp: number;
  timezone: string;
  /** Message after the TAB ('' if the line has no TAB). */
  message: string;
  hasTab: boolean;
}

export interface Reflog {
  fileSize: number;
  /** The stored bytes, for the raw text section. */
  source?: Buffer;
  /** Ref the log belongs to, e.g. "HEAD" or "refs/heads/main" (from the file path). */
  refName: string;
  entries: ReflogEntry[];
}

const LINE_RE = /^([0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) (.*) <([^>]*)> (-?\d+) ([+-]\d{4})(?:\t(.*))?$/s;

export function parseReflog(buf: Buffer, refName: string): Reflog {
  const entries: ReflogEntry[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    const end = nl < 0 ? buf.length : nl;
    const raw = buf.toString('utf8', pos, end);
    const m = LINE_RE.exec(raw);
    const e: ReflogEntry = {
      offset: pos,
      length: (nl < 0 ? end : end + 1) - pos,
      raw,
      hasNewline: nl >= 0,
      oldOid: '', newOid: '', name: '', email: '', timestamp: 0, timezone: '', message: '', hasTab: false,
    };
    if (m) {
      e.oldOid = m[1];
      e.newOid = m[2];
      e.name = m[3];
      e.email = m[4];
      e.timestamp = Number(m[5]);
      e.timezone = m[6];
      e.hasTab = m[7] !== undefined;
      e.message = m[7] ?? '';
    } else {
      e.malformed = raw === '' ? T`empty line` : T`does not match "<old> <new> <name> <<email>> <time> <tz>\\t<message>"`;
    }
    entries.push(e);
    pos = nl < 0 ? buf.length : nl + 1;
  }
  return { fileSize: buf.length, refName, entries, source: buf };
}

/** "logs/refs/heads/main" -> "refs/heads/main", "logs/HEAD" -> "HEAD". */
export function refNameFromLogPath(relPath: string): string {
  return relPath.split(/[\\/]/).join('/').replace(/^(?:worktrees\/[^/]+\/)?logs\//, '');
}

/** Short form used by `git reflog`: refs/heads/main -> main. */
function shortName(ref: string): string {
  return ref.replace(/^refs\/(heads|tags|remotes)\//, '');
}

const isZero = (oid: string) => /^0+$/.test(oid);

/** What the update did: created, deleted, or moved. */
function describeMove(e: ReflogEntry): string {
  if (isZero(e.oldOid) && isZero(e.newOid)) {
    return T`no object before or after`;
  }
  if (isZero(e.oldOid)) {
    return T`ref created`;
  }
  if (isZero(e.newOid)) {
    return T`ref deleted`;
  }
  return e.oldOid === e.newOid ? T`same object (no move)` : T`moved`;
}

function formatTime(sec: number, tz: string): string {
  const sign = tz.startsWith('-') ? -1 : 1;
  const offsetMin = sign * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(3, 5)));
  return new Date((sec + offsetMin * 60) * 1000).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, '') + ' ' + tz;
}

export function formatReflog(r: Reflog, opts: { maxRows?: number } = {}): string {
  const L: string[] = [];
  const max = opts.maxRows ?? 20000;
  const rule = '='.repeat(78);
  const at = (off: number) => `@${hex(off, 8)}`;
  const valid = r.entries.filter((e) => !e.malformed);
  const short = shortName(r.refName);

  L.push(T`# Git reflog of ${r.refName} — decoded view`);
  L.push(T`# This view has three parts:`);
  L.push(T`#   PART 1  SUMMARY      newest first, like \`git reflog\` (made by this viewer; the file is oldest first)`);
  L.push(T`#   PART 2  FILE LAYOUT  every line of the file, in file order, split into its fields`);
  L.push(rawTextIntro());
  L.push(T`# PART 1 repeats a few fields of PART 2 for a quick look; it adds nothing to the file.`);
  L.push('');

  L.push(rule);
  L.push(T`PART 1  SUMMARY  (made by this viewer; ${short}@{n} counts back from the newest entry)`);
  L.push(rule);
  L.push(T`${r.entries.length} line(s), ${valid.length} entr${valid.length === 1 ? 'y' : T`ies`}` +
    `${r.entries.length !== valid.length ? T`, ${r.entries.length - valid.length} malformed line(s)` : ''}`);
  L.push('');
  L.push(T`#  ref@{n}          new object${' '.repeat(Math.max(0, (valid[0]?.newOid.length ?? 40) - 10))}  time                        message`);
  const newestFirst = [...valid].reverse();
  newestFirst.slice(0, max).forEach((e, n) => {
    L.push(`${`${short}@{${n}}`.padEnd(17)} ${e.newOid}  ${formatTime(e.timestamp, e.timezone)}   ${e.message}`);
  });
  if (newestFirst.length > max) {
    L.push(T`... (${newestFirst.length - max} more entries not shown)`);
  }
  L.push('');
  L.push('');

  L.push(rule);
  L.push(T`PART 2  FILE LAYOUT  (everything stored in the file, in byte order)`);
  L.push(T`#   @0x... = byte offset from the start of the file`);
  L.push(T`#   each line: <old object> SP <new object> SP <name> SP <<email>> SP <time> SP <timezone> TAB <message> LF`);
  L.push(T`#   text in (parentheses) is an interpretation; everything else is the stored value`);
  L.push(rule);
  L.push('');
  // @{n} of each valid line, counted from the end
  const nOf = new Map<ReflogEntry, number>();
  newestFirst.forEach((e, n) => nOf.set(e, n));
  r.entries.slice(0, max).forEach((e, i) => {
    if (e.malformed) {
      L.push(T`### line ${i + 1}  ${at(e.offset)}, ${e.length} bytes  (MALFORMED: ${e.malformed})`);
      L.push(T`raw          ${JSON.stringify(e.raw)}`);
      L.push('');
      return;
    }
    L.push(T`### line ${i + 1}  ${at(e.offset)}, ${e.length} bytes  (${short}@{${nOf.get(e)}})`);
    L.push(T`old          ${e.oldOid}${isZero(e.oldOid) ? T`  (none)` : ''}`);
    L.push(T`new          ${e.newOid}${isZero(e.newOid) ? T`  (none)` : ''}  (${describeMove(e)})`);
    L.push(T`name         ${e.name}`);
    L.push(T`email        ${e.email}`);
    L.push(T`time         ${e.timestamp}  (${formatTime(e.timestamp, e.timezone)})`);
    L.push(T`timezone     ${e.timezone}`);
    if (e.hasTab) {
      const colon = e.message.indexOf(': ');
      L.push(T`message      ${e.message}${colon > 0 ? T`  (action: ${e.message.slice(0, colon)})` : ''}`);
    } else {
      L.push(T`message      (no TAB: this line has no message)`);
    }
    if (!e.hasNewline) {
      L.push(T`(no newline at the end of this line)`);
    }
    L.push('');
  });
  if (r.entries.length > max) {
    L.push(T`... (${r.entries.length - max} more lines not shown)`);
  }
  L.push(T`(end of file at ${at(r.fileSize)})`);
  L.push(...rawTextSection(r.source));
  L.push('');
  return L.join('\n');
}
