import { T } from './i18n';
// The last section of every text-file view: the file exactly as stored, with no interpretation.
// No VS Code dependency.

/** Header line naming PART 3 in a view's introduction. */
export function rawTextIntro(): string {
  return T`#   PART 3  RAW TEXT     the file exactly as it is stored (only a note if it has no final newline)`;
}

/** Lines of PART 3 for a file's bytes (skipped for binary or very large content). */
export function rawTextSection(buf: Buffer | undefined, maxBytes = 1 << 20): string[] {
  const rule = '='.repeat(78);
  const L = ['', rule, T`PART 3  RAW TEXT  (the file as stored: no offsets, no notes)`, rule];
  if (!buf) {
    return [];
  }
  if (buf.length === 0) {
    L.push(T`(empty file)`);
  } else if (buf.includes(0)) {
    L.push(T`(the file contains NUL bytes, so it is not shown as text; use Open Raw File)`);
  } else if (buf.length > maxBytes) {
    L.push(T`(the file is ${buf.length} bytes; only the first ${maxBytes} are shown)`);
    L.push(buf.toString('utf8', 0, maxBytes));
  } else {
    const text = buf.toString('utf8');
    L.push(text.endsWith('\n') ? text.slice(0, -1) : text);
    if (!text.endsWith('\n')) {
      L.push(T`(no newline at the end of the file)`);
    }
  }
  L.push(rule);
  L.push('');
  return L;
}
