// Display language: every visible English string has a Japanese entry with the same placeholders,
// and switching to Japanese changes only the viewer's own words, never the stored data.
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import * as ts from 'typescript';
import { JA } from '../src/git/i18n.ja';
import { setLocale, T, tr } from '../src/git/i18n';
import { formatLooseObject, parseLooseObjectFile } from '../src/git/looseObjectFile';
import { renderStateFile } from '../src/stateRender';

/** Tables read through tr() at the point of use; their strings are keys too. */
const TABLES = new Set(['CHUNK_NAMES', 'EXTENSION_NAMES', 'STAGE_NAMES', 'TODO_COMMANDS', 'KNOWN_KEYS', 'REF_PURPOSE',
  'HOOKS', 'FLEVEL_NAMES', 'TOP', 'REBASE_MERGE', 'REBASE_APPLY', 'SEQUENCER']);
/** Keys whose Japanese drops an English plural suffix on purpose. */
const PLURAL_KEYS = new Set([', {0} entr{1} with problems (see PART 2)', '{0} line(s), {1} entr{2}']);

const SRC = path.resolve(__dirname, '..', '..', 'src');

function sourceKeys(): Map<string, string> {
  const keys = new Map<string, string>();
  const files: string[] = [];
  const walkDir = (d: string): void => {
    for (const n of fs.readdirSync(d)) {
      const f = path.join(d, n);
      if (fs.statSync(f).isDirectory()) walkDir(f);
      else if (f.endsWith('.ts') && !f.endsWith('i18n.ja.ts')) files.push(f);
    }
  };
  walkDir(SRC);
  for (const file of files) {
    const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const add = (k: string): void => { if (/[A-Za-z]{2}/.test(k) && !keys.has(k)) keys.set(k, path.relative(SRC, file)); };
    const walk = (n: ts.Node, inTable: boolean): void => {
      if (ts.isTaggedTemplateExpression(n) && n.tag.getText() === 'T') {
        const t = n.template;
        const parts = ts.isNoSubstitutionTemplateLiteral(t) ? [t.text] : [t.head.text, ...t.templateSpans.map((s) => s.literal.text)];
        add(parts.reduce((acc, s, i) => (i === 0 ? s : `${acc}{${i - 1}}${s}`), ''));
      }
      let tbl = inTable;
      if (ts.isVariableDeclaration(n) && TABLES.has(n.name.getText())) tbl = true;
      if (tbl && ts.isStringLiteral(n)) {
        const p = n.parent;
        const isKey = ts.isPropertyAssignment(p) && p.name === n;
        const isKind = (ts.isCallExpression(p) && p.arguments[0] === n)
          || (ts.isArrayLiteralExpression(p) && p.elements.length === 2 && p.elements[0] === n && /^[a-z-]+$/.test(n.text));
        if (!isKey && !isKind) add(n.text);
      }
      ts.forEachChild(n, (c) => walk(c, tbl));
    };
    walk(sf, false);
  }
  return keys;
}

const placeholders = (s: string): string[] => (s.match(/\{\d+\}/g) ?? []).sort();

let tmp: string;
let gitDir: string;

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dotgit-i18n-'));
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T',
    GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...a: string[]): string => execFileSync('git', a, { cwd: tmp, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Yamada');
  fs.writeFileSync(path.join(tmp, 'a.txt'), 'hello\n');
  git('add', 'a.txt');
  git('commit', '-q', '--no-gpg-sign', '-m', 'first commit');
  gitDir = path.join(tmp, '.git');
});

after(() => {
  setLocale('en');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('every visible English string has a Japanese entry with the same placeholders', () => {
  const keys = sourceKeys();
  assert.ok(keys.size > 500, `only ${keys.size} keys found`);
  const missing = [...keys].filter(([k]) => JA[k] === undefined).map(([k, f]) => `${f}: ${k}`);
  assert.deepEqual(missing, []);
  const mismatched = [...keys.keys()].filter((k) => !PLURAL_KEYS.has(k) && JA[k] !== undefined
    && JSON.stringify(placeholders(k)) !== JSON.stringify(placeholders(JA[k])));
  assert.deepEqual(mismatched, []);
});

test('T and tr follow the locale and insert values unchanged', () => {
  setLocale('en');
  assert.equal(T`# What this file is for: ${'x {0} y'}`, '# What this file is for: x {0} y');
  setLocale('ja');
  const ja = T`# What this file is for: ${'x {0} y'}`;
  assert.ok(ja.includes('x {0} y'), ja);
  assert.ok(/[\u3040-\u30ff\u4e00-\u9fff]/.test(ja), ja);
  assert.equal(tr('a string with no entry'), 'a string with no entry');
  setLocale('en');
});

test('config view in Japanese: own words translated, stored text unchanged', async () => {
  const file = path.join(gitDir, 'config');
  const raw = fs.readFileSync(file, 'utf8');
  setLocale('en');
  const en = await renderStateFile(gitDir, file);
  setLocale('ja');
  const ja = await renderStateFile(gitDir, file);
  setLocale('en');
  assert.notEqual(ja, en);
  assert.ok(/[\u3040-\u30ff\u4e00-\u9fff]/.test(ja));
  // The raw text part repeats the file byte for byte in both languages.
  for (const line of raw.split('\n').filter((l) => l.length > 0)) {
    assert.ok(ja.includes(line), `missing stored line: ${line}`);
  }
  assert.ok(ja.includes('Yamada'));
  // Setting the locale back gives the English output again.
  assert.equal(await renderStateFile(gitDir, file), en);
});

test('commit message and loose object views keep stored values in Japanese', async () => {
  const msg = path.join(gitDir, 'COMMIT_EDITMSG');
  setLocale('ja');
  const text = await renderStateFile(gitDir, msg);
  assert.ok(text.includes('first commit'));
  assert.ok(/[\u3040-\u30ff\u4e00-\u9fff]/.test(text));

  const head = fs.readFileSync(path.join(gitDir, 'refs', 'heads', 'main'), 'utf8').trim();
  const objFile = path.join(gitDir, 'objects', head.slice(0, 2), head.slice(2));
  const layout = parseLooseObjectFile(fs.readFileSync(objFile));
  const ja = formatLooseObject(layout);
  setLocale('en');
  const en = formatLooseObject(layout);
  assert.notEqual(ja, en);
  for (const v of ['first commit', 't@example.com', head.slice(0, 7)]) assert.ok(ja.includes(v), v);
});
