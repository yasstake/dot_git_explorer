// "Copy as Markdown": the text made from the rows of a view.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { codeSpan, escapeMarkdown, renderMarkdown } from '../src/markdownTree';

test('rows become a nested list with code-span labels', () => {
  const md = renderMarkdown('.git', [
    { depth: 0, label: 'HEAD', description: 'ref: refs/heads/main' },
    { depth: 0, label: 'objects/', description: 'object database', badge: '•' },
    { depth: 1, label: 'e6/', badge: 'A' },
    { depth: 2, label: '9de29bb2d1d6434b8b29ae775ad8c2e48c5391', description: 'blob' },
    { depth: 0, label: 'tree', description: 'tree 4b825dc642cb', note: 'contents listed above' },
  ], { message: 'Tracking changes since 12:00', footer: ['Rows as expanded in the view.'] });
  assert.equal(md, [
    '# .git',
    '',
    '> Tracking changes since 12:00',
    '',
    '- `HEAD` ref: refs/heads/main',
    '- **•** `objects/` object database',
    '  - **A** `e6/`',
    '    - `9de29bb2d1d6434b8b29ae775ad8c2e48c5391` blob',
    '- `tree` tree 4b825dc642cb _(contents listed above)_',
    '',
    '_Rows as expanded in the view._',
    '',
  ].join('\n'));
});

test('labels with backticks and descriptions with markup are kept literal', () => {
  assert.equal(codeSpan('a`b'), '``a`b``');
  assert.equal(codeSpan('`x'), '`` `x ``');
  assert.equal(codeSpan('__init__.py'), '`__init__.py`');
  assert.equal(escapeMarkdown('*_[x]_* <b> (#1)'), '\\*\\_\\[x\\]\\_\\* \\<b\\> (#1)');
  assert.equal(escapeMarkdown('/home/u/dot_git_explorer _x_'), '/home/u/dot_git_explorer \\_x\\_');
  assert.equal(escapeMarkdown('two\nlines'), 'two lines');
});
