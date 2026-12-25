import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  DockerSandbox,
  LocalTempSandbox,
  type HostCommandRunner,
} from './index.js';

describe('LocalTempSandbox', () => {
  it('copies a local repo, supports read/write/exec, blocks traversal, and cleans up', async () => {
    const repoDir = await mkdtemp(path.join(tmpdir(), 'ai-test-repo-'));
    try {
      await writeFile(path.join(repoDir, 'hello.txt'), 'line1\nline2\n', 'utf8');

      const sandbox = new LocalTempSandbox({ repo: repoDir });
      await sandbox.start();

      const content = await sandbox.readFile('hello.txt');
      assert.equal(content, 'line1\nline2\n');

      await sandbox.writeFile('sub/new.txt', 'created');
      assert.equal(await sandbox.readFile('sub/new.txt'), 'created');

      const execRes = await sandbox.exec('cat sub/new.txt');
      assert.equal(execRes.exitCode, 0);
      assert.equal(execRes.stdout, 'created');

      await assert.rejects(() => sandbox.readFile('../escape.txt'), /escapes sandbox/i);

      await sandbox.destroy();
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});

describe('DockerSandbox', () => {
  it('starts container with no host bind-mounts, copies repo, execs, and destroys', async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const mockRunner: HostCommandRunner = async (cmd, args) => {
      calls.push({ cmd, args });
      if (args[0] === 'run') {
        return { exitCode: 0, stdout: 'container123\n', stderr: '', timedOut: false, durationMs: 5 };
      }
      if (args[0] === 'exec' && args.includes('cat -- \'/workspace/README.md\'')) {
        return { exitCode: 0, stdout: '# Demo\n', stderr: '', timedOut: false, durationMs: 5 };
      }
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false, durationMs: 5 };
    };

    const sandbox = new DockerSandbox({ repo: '/some/local/repo' }, mockRunner);
    await sandbox.start();

    const runCall = calls.find((c) => c.args[0] === 'run');
    assert.ok(runCall, 'expected docker run call');
    assert.equal(runCall.args.includes('-v'), false);
    assert.equal(runCall.args.includes('--volume'), false);
    assert.equal(runCall.args.includes('--mount'), false);

    assert.equal(await sandbox.readFile('README.md'), '# Demo\n');
    await assert.rejects(() => sandbox.readFile('../../etc/passwd'), /escapes sandbox/i);

    await sandbox.destroy();
    const rmCall = calls.find((c) => c.args[0] === 'rm');
    assert.ok(rmCall, 'expected docker rm call');
  });
});
