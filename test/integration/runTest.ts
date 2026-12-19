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
  await runTests({
    extensionDevelopmentPath,
    extensionTestsPath,
    launchArgs: [repo, '--disable-extensions', '--no-sandbox'],
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
