/**
 * Markdown text of a tree view (pure: no vscode import, so it can be unit tested).
 * Each row becomes a nested list item; the label is a code span so file names with
 * `_`, `*` or `#` are shown as they are.
 */

export interface MarkdownRow {
  /** 0 for top-level rows. */
  depth: number;
  label: string;
  description?: string;
  /** Short mark shown before the label (e.g. the snapshot's A / M / D). */
  badge?: string;
  /** Said after the row in italics (e.g. "listed above"). */
  note?: string;
}

/** A code span that holds any text, backticks included (CommonMark: fence longer than any run inside). */
export function codeSpan(text: string): string {
  if (text === '') {
    return '` `';
  }
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ') && text.trim() !== '') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

/**
 * Plain text that Markdown would otherwise read as formatting. Kept light so the raw text stays
 * readable: `_` inside a word (dot_git_explorer) and a `#` that does not start the line are left as they are.
 */
export function escapeMarkdown(text: string): string {
  return text
    .replace(/\r?\n/g, ' ')
    .replace(/[\\`*[\]<>~]/g, (c) => `\\${c}`)
    .replace(/_/g, (c, i: number, s: string) => (/[\p{L}\p{N}]/u.test(s[i - 1] ?? '') && /[\p{L}\p{N}]/u.test(s[i + 1] ?? '') ? c : `\\${c}`));
}

export function markdownRow(row: MarkdownRow): string {
  const parts = [`${'  '.repeat(row.depth)}-`];
  if (row.badge) {
    parts.push(`**${escapeMarkdown(row.badge)}**`);
  }
  parts.push(codeSpan(row.label));
  if (row.description) {
    parts.push(escapeMarkdown(row.description));
  }
  if (row.note) {
    parts.push(`_(${escapeMarkdown(row.note)})_`);
  }
  return parts.join(' ');
}

/** The whole text: a heading, an optional message, the list, and closing notes. */
export function renderMarkdown(title: string, rows: MarkdownRow[], opts: { message?: string; footer?: string[] } = {}): string {
  const lines = [`# ${escapeMarkdown(title).replace(/^#/, '\\#')}`, ''];
  if (opts.message) {
    lines.push(`> ${escapeMarkdown(opts.message)}`, '');
  }
  lines.push(...rows.map(markdownRow));
  if (opts.footer?.length) {
    lines.push('', ...opts.footer.map((f) => `_${escapeMarkdown(f)}_`));
  }
  return lines.join('\n') + '\n';
}
