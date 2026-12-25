import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import { LocalTempSandbox } from '@ai/sandbox';
import {
  AgentRunner,
  MockLLMClient,
  captureGitDiff,
  type StepEvent,
} from './index.js';

const execFileAsync = promisify(execFile);

describe('captureGitDiff untracked files', () => {
  it('includes newly created untracked files in diff and changedFiles', async () => {
    const repoDir = await mkdtemp(path.join(tmpdir(), 'ai-untracked-repo-'));
    try {
      await execFileAsync('git', ['init'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir });
      await writeFile(path.join(repoDir, 'existing.txt'), 'hello\n', 'utf8');
      await execFileAsync('git', ['add', 'existing.txt'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

      const sandbox = new LocalTempSandbox({ repo: repoDir });
      await sandbox.start();
      try {
        await sandbox.writeFile('brand-new.ts', 'export const created = true;\n');
        const result = await captureGitDiff(sandbox);
        assert.ok(result.changedFiles.includes('brand-new.ts'));
        assert.match(result.diff, /brand-new\.ts/);
        assert.match(result.diff, /\+export const created = true;/);
      } finally {
        await sandbox.destroy();
      }
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});

describe('AgentRunner AbortSignal', () => {
  it('emits run_failed with reason aborted and destroys sandbox cleanly when aborted', async () => {
    const repoDir = await mkdtemp(path.join(tmpdir(), 'ai-abort-repo-'));
    try {
      await writeFile(path.join(repoDir, 'a.txt'), 'ok', 'utf8');
      const controller = new AbortController();
      controller.abort();

      const events: StepEvent[] = [];
      const sandbox = new LocalTempSandbox({ repo: repoDir });
      const runner = new AgentRunner({
        sandbox,
        llm: new MockLLMClient(),
        repo: repoDir,
        task: 'Should abort immediately',
      });
      runner.emitter.on('event', (ev) => events.push(ev));

      const result = await runner.run(controller.signal);
      assert.equal(result.status, 'failed');
      const failed = events.find((e) => e.type === 'run_failed');
      assert.ok(failed && failed.type === 'run_failed');
      assert.equal(failed.reason, 'aborted');
      assert.equal(sandbox.workdir, '');
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});
