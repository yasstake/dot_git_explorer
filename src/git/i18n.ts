// Display language of the views: English (default) or Japanese.
// Visible text is written as t`English ${value}` in the source; the English text with the
// values replaced by {0}, {1}, ... is the key looked up in the Japanese table (./i18n.ja).
// Values (offsets, ids, stored text) are inserted unchanged. No VS Code dependency.

import { JA } from './i18n.ja';

export type Locale = 'en' | 'ja';

let locale: Locale = 'en';

export function setLocale(l: Locale): void {
  locale = l;
}

export function getLocale(): Locale {
  return locale;
}

/** The lookup key for a template: its literal parts joined with {0}, {1}, ... */
export function keyOf(strings: readonly string[]): string {
  return strings.reduce((acc, s, i) => (i === 0 ? s : `${acc}{${i - 1}}${s}`), '');
}

export function T(strings: TemplateStringsArray, ...values: unknown[]): string {
  if (locale === 'ja') {
    const tr = JA[keyOf(strings)];
    if (tr !== undefined) {
      return tr.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)]));
    }
  }
  return strings.reduce((acc, s, i) => (i === 0 ? s : acc + String(values[i - 1]) + s), '');
}

/** Translate a plain English string kept in a table (tables are built once, before a locale is chosen). */
export function tr(s: string): string {
  return locale === 'ja' ? JA[s] ?? s : s;
}
