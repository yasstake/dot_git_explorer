// Every command, menu entry and welcome text exists in both languages, and exactly one of the two is shown.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..', '..');
const json = (f: string) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
const OTHER = '.otherLanguage';
const KEY = 'dotGitExplorer.otherLanguage';
const { commands, menus, viewsWelcome } = json('package.json').contributes;
const en: Record<string, string> = json('package.nls.json');
const ja: Record<string, string> = json('package.nls.ja.json');

/** Entries of one set, with the parts that differ between the two sets removed. */
function set(entries: Record<string, unknown>[], other: boolean): string[] {
  return entries.filter((e) => String(e.command ?? e.contents).includes(OTHER) === other).map((e) => {
    const text = JSON.stringify(e).split(OTHER.slice(1)).join('');
    if (e.when !== undefined && e.when !== 'false') {
      assert.ok(String(e.when).endsWith(other ? KEY : `!${KEY}`), `${e.command ?? e.contents}: ${e.when}`);
      assert.equal(String(e.when).includes(`!${KEY}`), !other);
    }
    return text.replace(/!dotGitExplorer\."/, 'dotGitExplorer."').replace(/\.(%?")/g, '$1');
  });
}

test('every command, menu entry and welcome text has its counterpart in the other language', () => {
  for (const [name, entries] of Object.entries({ commands, viewsWelcome, ...menus }) as [string, Record<string, unknown>[]][]) {
    assert.ok(set(entries, false).length > 0, name);
    assert.deepEqual(set(entries, true), set(entries, false), name);
  }
});

test('every command has a condition in the command palette, so it is not listed twice', () => {
  const listed = new Set(menus.commandPalette.filter((e: { when?: string }) => e.when).map((e: { command: string }) => e.command));
  assert.deepEqual(commands.map((c: { command: string }) => c.command).filter((c: string) => !listed.has(c)), []);
});

test('the two translation files hold each other\'s texts', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ja).sort());
  for (const k of Object.keys(en).filter((n) => n.endsWith(OTHER))) {
    const base = k.slice(0, -OTHER.length);
    assert.equal(en[k], ja[base], k);
    assert.equal(ja[k], en[base], k);
  }
});
