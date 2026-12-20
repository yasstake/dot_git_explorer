// fsmonitor (core.fsmonitor): the FSMN index extension written by real git through a hook, the daemon's
// socket (never opened, only described) and its sync cookies.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { formatIndex, parseIndex } from '../src/git/indexFile';
import { decodeStateFile, formatStateDoc, stateFileSpec } from '../src/git/stateFiles';
import { filePurpose } from '../src/git/purpose';
import { describeEntry } from '../src/gitDir';
import { renderStateFile } from '../src/stateRender';

function makeRepo(): { repo: string; git: (...args: string[]) => string } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-fsm-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com',
        GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_NOSYSTEM: '1',
      },
    });
  git('init', '-q', '-b', 'main');
  for (const f of ['a', 'b', 'c', 'd']) {
    fs.writeFileSync(path.join(repo, f), `${f}\n`);
  }
  git('add', '.');
  git('commit', '-qm', 'init');
  return { repo, git };
}

test('FSMN written by git through a core.fsmonitor hook is decoded', () => {
  const { repo, git } = makeRepo();
  const hook = path.join(repo, '.git', 'my-fsmonitor-hook');
  // Protocol v2 hook: print the new token, NUL, then the changed paths, NUL-separated.
  fs.writeFileSync(hook, "#!/bin/sh\nprintf 'tok-42\\0b\\0'\n", { mode: 0o755 });
  git('config', 'core.fsmonitor', hook);
  git('update-index', '--fsmonitor');
  fs.writeFileSync(path.join(repo, 'b'), 'changed\n'); // stays modified, so its bit stays set
  git('status', '--porcelain');
  const idx = parseIndex(fs.readFileSync(path.join(repo, '.git', 'index')));
  const ext = idx.extensions.find((x) => x.signature === 'FSMN');
  assert.ok(ext?.fsmonitor, 'FSMN extension present and decoded');
  assert.equal(ext.fsmonitor.version, 2);
  assert.equal(ext.fsmonitor.token, 'tok-42');
  // git ls-files -f: uppercase tag = not marked valid by the monitor = bit set.
  const dirty = git('ls-files', '-f').split('\n').filter(Boolean)
    .map((l, i) => (l[0] === l[0].toUpperCase() ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(ext.fsmonitor.dirty, dirty);
  assert.ok(dirty.includes(1), 'b was reported as changed');
  const text = formatIndex(idx);
  assert.match(text, /FSMN/);
  assert.match(text, /token +"tok-42"/);
  assert.match(text, /\[1\] b/);
});

/** Put an extension before the checksum of an index and fix the checksum. */
function withExtension(index: Buffer, sig: string, data: Buffer): Buffer {
  const body = index.subarray(0, index.length - 20);
  const head = Buffer.alloc(8);
  head.write(sig, 0, 'latin1');
  head.writeUInt32BE(data.length, 4);
  const all = Buffer.concat([body, head, data]);
  return Buffer.concat([all, createHash('sha1').update(all).digest()]);
}

function ewah(bitSize: number, literal: bigint): Buffer {
  const b = Buffer.alloc(4 + 4 + 16 + 4);
  b.writeUInt32BE(bitSize, 0);
  b.writeUInt32BE(2, 4);
  b.writeBigUInt64BE(1n << 33n, 8); // RLW: no run, one literal word
  b.writeBigUInt64BE(literal, 16);
  b.writeUInt32BE(0, 24);
  return b;
}

test('FSMN version 1 (time stamp) and the built-in daemon token are explained', () => {
  const { repo } = makeRepo();
  const index = fs.readFileSync(path.join(repo, '.git', 'index'));
  const bm = ewah(4, 0b1001n);
  const v1 = Buffer.alloc(4 + 8 + 4);
  v1.writeUInt32BE(1, 0);
  v1.writeBigUInt64BE(1700000000123456789n, 4);
  v1.writeUInt32BE(bm.length, 12);
  const idx1 = parseIndex(withExtension(index, 'FSMN', Buffer.concat([v1, bm])));
  const f1 = idx1.extensions[idx1.extensions.length - 1].fsmonitor;
  assert.equal(f1?.timestampNs, 1700000000123456789n);
  assert.deepEqual(f1?.dirty, [0, 3]);
  assert.match(formatIndex(idx1), /2023-11-14T22:13:20\.123Z/);

  const token = Buffer.from('builtin:abc-123:7\0');
  const size = Buffer.alloc(4);
  size.writeUInt32BE(bm.length);
  const v2 = Buffer.concat([Buffer.from([0, 0, 0, 2]), token, size, bm]);
  const text = formatIndex(parseIndex(withExtension(index, 'FSMN', v2)));
  assert.match(text, /built-in fsmonitor--daemon: token id abc-123, sequence number 7/);
  assert.match(text, /\[0\] a/);
  assert.match(text, /\[3\] d/);
});

test('fsmonitor--daemon.ipc socket is described without being read', async () => {
  const { repo } = makeRepo();
  const gitDir = path.join(repo, '.git');
  const sock = path.join(gitDir, 'fsmonitor--daemon.ipc');
  let connected = false;
  const server = net.createServer(() => (connected = true));
  await new Promise<void>((resolve) => server.listen(sock, resolve));
  try {
    assert.equal(stateFileSpec('fsmonitor--daemon.ipc')?.kind, 'socket');
    assert.match(filePurpose('fsmonitor--daemon.ipc'), /fsmonitor--daemon/);
    const text = await renderStateFile(gitDir, sock);
    assert.match(text, /Unix domain socket/);
    assert.match(text, /nothing stored/);
    assert.equal(connected, false);
  } finally {
    server.close();
  }
});

test('fsmonitor cookies and the daemon directory', () => {
  assert.equal(stateFileSpec('fsmonitor--daemon/cookies/1234-0')?.kind, 'cookie');
  assert.ok(describeEntry('fsmonitor--daemon'));
  assert.ok(describeEntry('fsmonitor--daemon/cookies'));
  const doc = decodeStateFile('fsmonitor--daemon/cookies/1234-0', Buffer.alloc(0));
  assert.ok(doc);
  assert.match(formatStateDoc(doc), /only its appearance matters/);
});
