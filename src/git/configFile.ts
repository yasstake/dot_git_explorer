// Decode git config files (.git/config, config.worktree) keeping the byte offset of every
// entry, following git's own parsing rules (sections, subsections, quoting, escapes,
// comments, continuation lines), and render them without changing any stored value.
// No VS Code dependency.
//
// Format reference: https://git-scm.com/docs/git-config#_configuration_file
import { T, tr } from './i18n';
import { rawTextIntro, rawTextSection } from './rawText';

export type ConfigEntryKind = 'section' | 'variable' | 'comment' | 'blank' | 'invalid';

export interface ConfigEntry {
  kind: ConfigEntryKind;
  offset: number;
  length: number;
  /** The stored bytes of this entry (may span several lines for continued values). */
  raw: string;
  /** 1-based line number where the entry starts. */
  line: number;
  /** section: name as written, lowercased name, subsection (case kept), old "[a.b]" style flag. */
  section?: string;
  subsection?: string;
  oldStyle?: boolean;
  /** variable: name as written, and the value after unquoting/unescaping (undefined = no "="). */
  key?: string;
  value?: string;
  /** Full lowercased key as `git config --list` prints it: section.subsection.key */
  fullKey?: string;
  /** Problems git would report or silently fix. */
  notes?: string[];
}

export interface ConfigFile {
  fileSize: number;
  /** The stored bytes, for the raw text section. */
  source?: Buffer;
  entries: ConfigEntry[];
}

const isAlpha = (c: number) => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
const isAlnum = (c: number) => isAlpha(c) || (c >= 0x30 && c <= 0x39);
const isBlank = (c: number) => c === 0x20 || c === 0x09 || c === 0x0d;

export function parseConfig(buf: Buffer): ConfigFile {
  const entries: ConfigEntry[] = [];
  let pos = 0;
  let line = 1;
  let section: string | undefined;
  let subsection: string | undefined;
  const at = () => buf[pos];
  const push = (e: Omit<ConfigEntry, 'raw' | 'length'> & { end: number }) => {
    const { end, ...rest } = e;
    entries.push({ ...rest, length: end - e.offset, raw: buf.toString('utf8', e.offset, end) });
  };
  const toEol = () => {
    while (pos < buf.length && at() !== 0x0a) {
      pos++;
    }
  };
  const eatNewline = () => {
    if (pos < buf.length && at() === 0x0a) {
      pos++;
      line++;
    }
  };
  /** Comment (# or ;) from pos to the end of the line, as its own entry. */
  const comment = () => {
    const start = pos;
    const ln = line;
    toEol();
    push({ kind: 'comment', offset: start, line: ln, end: pos });
  };

  while (pos < buf.length) {
    const lineStart = pos;
    while (pos < buf.length && isBlank(at())) {
      pos++;
    }
    if (pos >= buf.length || at() === 0x0a) {
      push({ kind: 'blank', offset: lineStart, line, end: pos });
      eatNewline();
      continue;
    }
    const c = at();
    if (c === 0x23 || c === 0x3b) {
      comment();
      eatNewline();
      continue;
    }
    if (c === 0x5b) {
      // [section] or [section "subsection"] or old style [section.subsection]
      const start = pos;
      const ln = line;
      pos++;
      let name = '';
      while (pos < buf.length && (isAlnum(at()) || at() === 0x2d || at() === 0x2e)) {
        name += String.fromCharCode(at());
        pos++;
      }
      const notes: string[] = [];
      let sub: string | undefined;
      let oldStyle = false;
      if (at() === 0x20 || at() === 0x09) {
        while (isBlank(at())) {
          pos++;
        }
        if (at() === 0x22) {
          pos++;
          const bytes: number[] = [];
          while (pos < buf.length && at() !== 0x22 && at() !== 0x0a) {
            if (at() === 0x5c && pos + 1 < buf.length && buf[pos + 1] !== 0x0a) {
              pos++;
            }
            bytes.push(at());
            pos++;
          }
          if (at() === 0x22) {
            pos++;
          } else {
            notes.push(T`unterminated subsection quote`);
          }
          sub = Buffer.from(bytes).toString('utf8');
        } else {
          notes.push(T`expected a quoted subsection name`);
        }
      } else if (name.includes('.')) {
        oldStyle = true;
      }
      if (at() === 0x5d) {
        pos++;
        if (oldStyle) {
          const dot = name.indexOf('.');
          sub = name.slice(dot + 1).toLowerCase();
          name = name.slice(0, dot);
        }
        section = name.toLowerCase();
        subsection = sub;
        push({ kind: 'section', offset: start, line: ln, end: pos, section: name, subsection: sub, oldStyle, notes: notes.length ? notes : undefined });
      } else {
        toEol();
        push({ kind: 'invalid', offset: start, line: ln, end: pos, notes: [T`bad section header (git refuses this file)`] });
        section = undefined;
      }
      // The rest of the line may hold a variable or a comment; loop again without eating the newline.
      let q = pos;
      while (q < buf.length && isBlank(buf[q])) {
        q++;
      }
      if (q >= buf.length || buf[q] === 0x0a) {
        const last = entries[entries.length - 1];
        last.length = q - last.offset;
        last.raw = buf.toString('utf8', last.offset, q);
        pos = q;
        eatNewline();
      }
      continue;
    }
    if (isAlpha(c)) {
      const start = pos;
      const ln = line;
      let key = '';
      while (pos < buf.length && (isAlnum(at()) || at() === 0x2d)) {
        key += String.fromCharCode(at());
        pos++;
      }
      while (pos < buf.length && isBlank(at())) {
        pos++;
      }
      const notes: string[] = [];
      let value: string | undefined;
      let trailingComment = -1;
      if (at() === 0x3d) {
        pos++;
        // Value rules (config.c parse_value): leading blanks dropped, blanks inside the value outside
        // quotes kept as they are (git before 2.45 turned each into a space) and dropped at the end, quotes toggle, escapes \n \t \b \\ \",
        // backslash-newline continues the value, # or ; outside quotes start a comment.
        const out: number[] = [];
        let quote = false;
        let blanks: number[] = [];
        for (;;) {
          if (pos >= buf.length) {
            if (quote) {
              notes.push(T`unterminated quote`);
            }
            break;
          }
          const ch = at();
          if (ch === 0x0a) {
            if (quote) {
              notes.push(T`newline inside quotes (git refuses this file)`);
            }
            break;
          }
          if (!quote && (ch === 0x3b || ch === 0x23)) {
            trailingComment = pos;
            break;
          }
          if (!quote && isBlank(ch)) {
            if (out.length) {
              blanks.push(ch);
            }
            pos++;
            continue;
          }
          out.push(...blanks);
          blanks = [];
          if (ch === 0x5c) {
            const nx = buf[pos + 1];
            pos += 2;
            if (nx === 0x0a) {
              line++;
              continue;
            }
            const map: Record<number, number> = { 0x6e: 0x0a, 0x74: 0x09, 0x62: 0x08, 0x5c: 0x5c, 0x22: 0x22 };
            if (nx !== undefined && map[nx] !== undefined) {
              out.push(map[nx]);
            } else {
              notes.push(T`invalid escape "\\${nx === undefined ? '' : String.fromCharCode(nx)}" (git refuses this file)`);
            }
            continue;
          }
          if (ch === 0x22) {
            quote = !quote;
            pos++;
            continue;
          }
          out.push(ch);
          pos++;
        }
        value = Buffer.from(out).toString('utf8');
      } else if (pos < buf.length && at() !== 0x0a && at() !== 0x23 && at() !== 0x3b) {
        toEol();
        push({ kind: 'invalid', offset: start, line: ln, end: pos, notes: [T`expected "=" after the key (git refuses this file)`] });
        eatNewline();
        continue;
      } else if (pos < buf.length && (at() === 0x23 || at() === 0x3b)) {
        trailingComment = pos;
      }
      if (section === undefined) {
        notes.push(T`variable outside any section (git refuses this file)`);
      }
      const end = trailingComment >= 0 ? trailingComment : pos;
      const fullKey = section === undefined ? undefined
        : `${section}${subsection !== undefined ? `.${subsection}` : ''}.${key.toLowerCase()}`;
      push({ kind: 'variable', offset: start, line: ln, end, key, value, fullKey, notes: notes.length ? notes : undefined });
      if (trailingComment >= 0) {
        pos = trailingComment;
        comment();
      }
      eatNewline();
      continue;
    }
    const start = pos;
    const ln = line;
    toEol();
    push({ kind: 'invalid', offset: start, line: ln, end: pos, notes: [T`not a section, variable or comment (git refuses this file)`] });
    eatNewline();
  }
  return { fileSize: buf.length, entries, source: buf };
}

/** The effective list, like `git config --file <f> --list` (value-less keys print without "="). */
export function configList(c: ConfigFile): string[] {
  return c.entries
    .filter((e) => e.kind === 'variable' && e.fullKey)
    .map((e) => (e.value === undefined ? e.fullKey! : `${e.fullKey}=${e.value}`));
}

// ---------------------------------------------------------------------------
// Text rendering

/** Short explanations of keys that show up in a repository's own config. */
const KNOWN_KEYS: [RegExp, string][] = [
  [/^core\.repositoryformatversion$/, 'repository format: 0 = original, 1 = uses extensions.*'],
  [/^core\.filemode$/, 'track the executable bit of files'],
  [/^core\.bare$/, 'true = no working tree (a bare repository)'],
  [/^core\.logallrefupdates$/, 'keep reflogs (logs/) for branches and HEAD'],
  [/^core\.ignorecase$/, 'the file system ignores case in file names'],
  [/^core\.precomposeunicode$/, 'macOS: store file names in precomposed Unicode'],
  [/^core\.symlinks$/, 'check out symbolic links as links (false = as plain files)'],
  [/^core\.autocrlf$/, 'convert line endings between LF in the repository and CRLF in the working tree'],
  [/^core\.worktree$/, 'path of the working tree, when it is not the parent of .git'],
  [/^core\.sparsecheckout$/, 'only check out the paths listed in info/sparse-checkout'],
  [/^extensions\.objectformat$/, 'hash used for object ids (sha1 or sha256)'],
  [/^extensions\.worktreeconfig$/, 'read config.worktree files of each worktree'],
  [/^extensions\.refstorage$/, 'how refs are stored (files or reftable)'],
  [/^extensions\.partialclone$/, 'promisor remote for objects not downloaded yet (partial clone)'],
  [/^remote\.[^.]+.*\.url$/, 'where this remote is fetched from'],
  [/^remote\.[^.]+.*\.pushurl$/, 'where this remote is pushed to'],
  [/^remote\.[^.]+.*\.fetch$/, 'refspec: which remote refs are fetched into which local refs'],
  [/^remote\.[^.]+.*\.promisor$/, 'this remote can supply missing objects later (partial clone)'],
  [/^remote\.[^.]+.*\.partialclonefilter$/, 'filter used when fetching from this remote (partial clone)'],
  [/^branch\..+\.remote$/, 'remote this branch tracks'],
  [/^branch\..+\.merge$/, 'ref on the remote this branch tracks (its upstream)'],
  [/^branch\..+\.rebase$/, 'pull rebases instead of merging for this branch'],
  [/^user\.name$/, 'author / committer name for new commits'],
  [/^user\.email$/, 'author / committer email for new commits'],
  [/^user\.signingkey$/, 'key used to sign commits and tags'],
  [/^commit\.gpgsign$/, 'sign every commit'],
  [/^gpg\.format$/, 'signature format (openpgp, x509, ssh)'],
  [/^include\.path$/, 'another config file read at this point'],
  [/^includeif\..+\.path$/, 'another config file read at this point when the condition matches'],
  [/^submodule\..+\.url$/, 'where this submodule is cloned from'],
  [/^submodule\..+\.active$/, 'this submodule is checked out'],
  [/^lfs\..+$/, 'Git LFS setting'],
  [/^pull\.rebase$/, 'pull rebases instead of merging'],
  [/^init\.defaultbranch$/, 'branch name used by git init'],
  [/^gc\..+$/, 'garbage collection / repacking setting'],
  [/^maintenance\..+$/, 'git maintenance setting'],
  [/^pack\..+$/, 'packfile writing setting'],
  [/^index\..+$/, 'index file setting'],
  [/^fetch\..+$/, 'fetch setting'],
  [/^push\..+$/, 'push setting'],
];

function explain(fullKey: string): string | undefined {
  const text = KNOWN_KEYS.find(([re]) => re.test(fullKey))?.[1];
  return text && tr(text);
}

function hex(n: number, width: number): string {
  return '0x' + n.toString(16).padStart(width, '0');
}

export function formatConfig(c: ConfigFile, opts: { name?: string; maxRows?: number } = {}): string {
  const L: string[] = [];
  const max = opts.maxRows ?? 20000;
  const rule = '='.repeat(78);
  const at = (off: number) => `@${hex(off, 8)}`;
  const vars = c.entries.filter((e) => e.kind === 'variable' && e.fullKey);
  const problems = c.entries.filter((e) => e.kind === 'invalid' || e.notes?.length);

  L.push(T`# Git config file${opts.name ? ` (${opts.name})` : ''} — decoded view`);
  L.push(T`# This view has three parts:`);
  L.push(T`#   PART 1  SUMMARY      the settings as \`git config --list\` shows them, with a short note on`);
  L.push(T`#                        well-known keys (made by this viewer; the notes are not in the file)`);
  L.push(T`#   PART 2  FILE LAYOUT  every entry of the file, in file order, split into its fields`);
  L.push(rawTextIntro());
  L.push('');

  L.push(rule);
  L.push(T`PART 1  SUMMARY  (made by this viewer)`);
  L.push(rule);
  L.push(T`${vars.length} setting(s) in ${c.entries.filter((e) => e.kind === 'section').length} section header(s)` +
    (problems.length ? T`, ${problems.length} entr${problems.length === 1 ? 'y' : T`ies`} with problems (see PART 2)` : ''));
  const counts = new Map<string, number>();
  for (const v of vars) {
    counts.set(v.fullKey!, (counts.get(v.fullKey!) ?? 0) + 1);
  }
  L.push('');
  L.push(T`#   key = value   (lowercased section and key, subsection as written; like \`git config --list\`)`);
  for (const v of vars.slice(0, max)) {
    const note = explain(v.fullKey!);
    const multi = counts.get(v.fullKey!)! > 1 ? T`  [set more than once: multi-valued, or the last one wins]` : '';
    L.push(`${v.value === undefined ? v.fullKey : `${v.fullKey} = ${v.value}`}${multi}`);
    if (note) {
      L.push(`      (${note})`);
    }
  }
  L.push('');
  L.push('');

  L.push(rule);
  L.push(T`PART 2  FILE LAYOUT  (everything stored in the file, in byte order)`);
  L.push(T`#   @0x... = byte offset from the start of the file; L<n> = line number`);
  L.push(T`#   text in (parentheses) is an interpretation; everything else is the stored text`);
  L.push(rule);
  L.push('');
  for (const e of c.entries.slice(0, max)) {
    const head = `${at(e.offset)} L${String(e.line).padEnd(4)} `;
    switch (e.kind) {
      case 'blank':
        L.push(T`${head}(blank line${e.raw ? `: ${JSON.stringify(e.raw)}` : ''})`);
        break;
      case 'comment':
        L.push(T`${head}${e.raw}   (comment)`);
        break;
      case 'section':
        L.push(T`${head}${e.raw}   (section "${e.section!.toLowerCase()}"${e.subsection !== undefined ? T`, subsection "${e.subsection}"` : ''}` +
          `${e.oldStyle ? T`, old "[a.b]" style: the subsection is lowercased` : ''})`);
        break;
      case 'variable': {
        const shown = e.raw.includes('\n') ? JSON.stringify(e.raw) : e.raw;
        const value = e.value === undefined ? T`no "=": the value is true`
          : e.raw.slice(e.raw.indexOf('=') + 1).trim() === e.value ? '' : T`value after unquoting: ${JSON.stringify(e.value)}`;
        L.push(`${head}${shown}   (${e.fullKey ?? e.key}${value ? `; ${value}` : ''})`);
        break;
      }
      default:
        L.push(T`${head}${JSON.stringify(e.raw)}   (INVALID)`);
    }
    for (const n of e.notes ?? []) {
      L.push(T`            WARNING: ${n}`);
    }
  }
  if (c.entries.length > max) {
    L.push(T`... (${c.entries.length - max} more entries not shown)`);
  }
  L.push(T`(end of file at ${at(c.fileSize)})`);
  L.push(...rawTextSection(c.source));
  L.push('');
  return L.join('\n');
}
