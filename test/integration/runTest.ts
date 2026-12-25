// Launches a real VS Code with this extension and a temporary git repo as the workspace.
// Run with: npm run test:integration (needs a display; use xvfb-run on headless Linux).
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTests } from '@vscode/test-electron';

async function main() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-repo-'));
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'init']);
  // Also pack the objects (without deleting the loose copies) so the pack views can be tested.
  execFileSync('git', ['-C', repo, 'repack', '-q']);
  execFileSync('git', ['-C', repo, 'commit-graph', 'write', '--reachable']);
  execFileSync('git', ['-C', repo, 'multi-pack-index', 'write', '--bitmap']);

  const extensionDevelopmentPath = path.resolve(__dirname, '../../..');
  const extensionTestsPath = path.resolve(__dirname, './suite');
  // A short path: VS Code puts a socket in it, and macOS limits those to 103 characters.
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-ud-'));
  const options = ['--disable-extensions', '--no-sandbox', `--user-data-dir=${userData}`];
  await runTests({
    extensionDevelopmentPath,
    extensionTestsPath,
    launchArgs: [repo, ...options],
  });

  const worktree = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dge-wt-')), 'side');
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'side', worktree]);
  await runTests({
    extensionDevelopmentPath,
    extensionTestsPath: path.resolve(__dirname, './worktreeSuite'),
    launchArgs: [worktree, ...options],
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
