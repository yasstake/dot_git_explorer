// .gitignore / info/exclude / core.excludesFile patterns, matched the way git does, to tell which
// working tree files are ignored. No VS Code dependency.
//
// Format reference: https://git-scm.com/docs/gitignore

/** One pattern line, compiled. */
export interface IgnoreRule {
  /** Folder of the file the pattern came from, relative to the working tree root ('' = root, '/'-separated). */
  base: string;
  negate: boolean;
  dirOnly: boolean;
  /** The pattern had a slash (other than a trailing one): matched against the path below `base`, else against the name. */
  anchored: boolean;
  regex: RegExp;
  /** The line as written, and where it came from (for tooltips). */
  pattern: string;
  source: string;
  line: number;
}

/** Turn a glob (without the leading '!' and trailing '/') into a regular expression source. */
function globToRegex(glob: string): string {
  let out = '';
  let i = 0;
  // "**/" at the start, "/**" at the end and "/**/" in the middle match any number of folders.
  if (glob.startsWith('**/')) {
    out += '(?:.*/)?';
    i = 3;
  }
  while (i < glob.length) {
    const c = glob[i];
    if (c === '/' && glob.startsWith('/**/', i)) {
      out += '/(?:.*/)?';
      i += 4;
    } else if (c === '/' && glob.slice(i) === '/**') {
      out += '/.*';
      i += 3;
    } else if (c === '*') {
      while (glob[i] === '*') {
        i++; // other runs of asterisks are a plain asterisk
      }
      out += '[^/]*';
    } else if (c === '?') {
      out += '[^/]';
      i++;
    } else if (c === '[') {
      const end = findClassEnd(glob, i);
      if (end < 0) {
        out += '\\[';
        i++;
        continue;
      }
      let body = glob.slice(i + 1, end);
      let neg = false;
      if (body.startsWith('!') || body.startsWith('^')) {
        neg = true;
        body = body.slice(1);
      }
      body = body.replace(/\\(.)/g, '$1').replace(/[\\\]^]/g, '\\$&');
      out += `[${neg ? '^/' : ''}${body}]`;
      i = end + 1;
    } else if (c === '\\' && i + 1 < glob.length) {
      out += escapeRegex(glob[i + 1]);
      i += 2;
    } else {
      out += escapeRegex(c);
      i++;
    }
  }
  return out;
}

function findClassEnd(glob: string, start: number): number {
  let j = start + 1;
  if (glob[j] === '!' || glob[j] === '^') {
    j++;
  }
  if (glob[j] === ']') {
    j++; // a ']' right after '[' is part of the set
  }
  for (; j < glob.length; j++) {
    if (glob[j] === '\\') {
      j++;
    } else if (glob[j] === ']') {
      return j;
    }
  }
  return -1;
}

function escapeRegex(c: string): string {
  return c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** Parse the text of one ignore file into rules (in file order). */
export function parseIgnore(text: string, base: string, source: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  text.split(/\r?\n/).forEach((raw, idx) => {
    // Trailing spaces are dropped, except one escaped with a backslash ("\ ").
    let end = raw.length;
    while (end > 0 && raw[end - 1] === ' ') {
      end--;
    }
    if (end < raw.length && end > 0 && raw[end - 1] === '\\') {
      end++;
    }
    let line = raw.slice(0, end);
    if (line === '' || line.startsWith('#')) {
      return;
    }
    let negate = false;
    if (line.startsWith('!')) {
      negate = true;
      line = line.slice(1);
    } else if (line.startsWith('\\!') || line.startsWith('\\#')) {
      line = line.slice(1);
    }
    let dirOnly = false;
    if (line.endsWith('/')) {
      dirOnly = true;
      line = line.replace(/\/+$/, '');
    }
    if (line === '') {
      return;
    }
    const anchored = line.includes('/');
    if (line.startsWith('/')) {
      line = line.slice(1);
    }
    rules.push({
      base, negate, dirOnly, anchored, regex: new RegExp(`^${globToRegex(line)}$`),
      pattern: raw.trim(), source, line: idx + 1,
    });
  });
  return rules;
}

/**
 * The last rule matching a path (relative to the working tree root, '/'-separated), given rules in
 * order of increasing priority: core.excludesFile, info/exclude, then each .gitignore from the root
 * down. Its `negate` says whether the path is re-included. Does not look at parent folders: the
 * caller stops walking into an ignored folder, as git does.
 */
export function matchIgnore(rules: IgnoreRule[], relPath: string, isDir: boolean): IgnoreRule | undefined {
  for (let i = rules.length - 1; i >= 0; i--) {
    const r = rules[i];
    if (r.dirOnly && !isDir) {
      continue;
    }
    let sub: string;
    if (r.base === '') {
      sub = relPath;
    } else if (relPath.startsWith(r.base + '/')) {
      sub = relPath.slice(r.base.length + 1);
    } else {
      continue;
    }
    const subject = r.anchored ? sub : sub.slice(sub.lastIndexOf('/') + 1);
    if (r.regex.test(subject)) {
      return r;
    }
  }
  return undefined;
}

export function isIgnored(rules: IgnoreRule[], relPath: string, isDir: boolean): boolean {
  const r = matchIgnore(rules, relPath, isDir);
  return r !== undefined && !r.negate;
}
