import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { E2BSandbox, isE2BAvailable, type E2BClient } from './index.js';

describe('E2BSandbox', () => {
  it('boots a cloud sandbox, clones a git repo, runs exec/read/write, blocks traversal, and destroys', async () => {
    const calls: string[] = [];
    const files = new Map<string, string>();

    const mockClient: E2BClient = {
      async createSandbox({ templateId }) {
        calls.push(`create:${templateId}`);
        return { sandboxId: 'sbx_test_123' };
      },
      async exec(sandboxId, cmd, opts) {
        calls.push(`exec:${sandboxId}:${cmd}:cwd=${opts.cwd}`);
        return { exitCode: 0, stdout: 'ok\n', stderr: '', timedOut: false, durationMs: 4 };
      },
      async readFile(_sandboxId, filePath) {
        calls.push(`read:${filePath}`);
        const content = files.get(filePath);
        if (content === undefined) throw new Error('ENOENT');
        return content;
      },
      async writeFile(_sandboxId, filePath, content) {
        calls.push(`write:${filePath}`);
        files.set(filePath, content);
      },
      async killSandbox(sandboxId) {
        calls.push(`kill:${sandboxId}`);
      },
    };

    const sandbox = new E2BSandbox({
      repo: 'https://github.com/acme/demo.git',
      apiKey: 'e2b_test_key',
      templateId: 'node-22',
      client: mockClient,
    });

    await sandbox.start();
    assert.ok(calls.some((c) => c === 'create:node-22'));
    assert.ok(calls.some((c) => c.includes('git clone --depth 1') && c.includes('acme/demo.git')));

    await sandbox.writeFile('src/index.ts', 'export const ok = true;');
    assert.equal(await sandbox.readFile('src/index.ts'), 'export const ok = true;');

    const res = await sandbox.exec('pnpm test', { timeoutMs: 5_000 });
    assert.equal(res.exitCode, 0);
    assert.equal(res.stdout, 'ok\n');

    await assert.rejects(() => sandbox.readFile('../../etc/passwd'), /escapes sandbox/i);

    await sandbox.destroy();
    assert.ok(calls.includes('kill:sbx_test_123'));
  });

  it('rejects local paths on start and checks isE2BAvailable', async () => {
    assert.equal(isE2BAvailable(''), false);
    assert.equal(isE2BAvailable('e2b_key'), true);

    const sandbox = new E2BSandbox({
      repo: '/tmp/local-repo',
      apiKey: 'e2b_test_key',
    });
    await assert.rejects(() => sandbox.start(), /requires a remote git URL/i);
  });
});
