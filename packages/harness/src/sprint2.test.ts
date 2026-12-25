import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import { LocalTempSandbox, type ExecResult, type SandboxProvider } from '@ai/sandbox';
import {
  AgentRunner,
  MockLLMClient,
  buildDoomLoopPrompt,
  buildSystemPrompt,
  buildVerificationFailedPrompt,
  generateRepoMap,
  publishPullRequest,
  type StepEvent,
} from './index.js';

const execFileAsync = promisify(execFile);

describe('generateRepoMap', () => {
  it('bounds tree to 150 entries, ignores build/cache dirs, and appends package.json scripts', async () => {
    const fakeEntries = Array.from({ length: 165 }, (_, i) => `./file-${String(i).padStart(3, '0')}.ts`).join('\n');
    let capturedCmd = '';
    const mockSandbox: SandboxProvider = {
      kind: 'local',
      workdir: '/tmp/mock',
      async start() {},
      async exec(cmd): Promise<ExecResult> {
        capturedCmd = cmd;
        return { exitCode: 0, stdout: fakeEntries, stderr: '', timedOut: false, durationMs: 1 };
      },
      async readFile(filePath) {
        if (filePath === 'package.json') {
          return JSON.stringify({ scripts: { test: 'vitest', typecheck: 'tsc --noEmit' } });
        }
        throw new Error('not found');
      },
      async writeFile() {},
      async destroy() {},
    };

    const map = await generateRepoMap(mockSandbox);
    assert.match(capturedCmd, /\.git/);
    assert.match(capturedCmd, /node_modules/);
    assert.match(capturedCmd, /dist/);
    assert.match(capturedCmd, /\.next/);
    assert.match(capturedCmd, /coverage/);
    assert.match(map, /truncated at 150 entries/);
    assert.match(map, /### Root package\.json Scripts/);
    assert.match(map, /- test: vitest/);
    assert.match(map, /- typecheck: tsc --noEmit/);
    assert.match(map, /file-149\.ts/);
    assert.doesNotMatch(map, /file-150\.ts/);
  });
});

describe('prompts', () => {
  it('buildSystemPrompt includes workflow, strict constraints, verify gate, and repo map', () => {
    const prompt = buildSystemPrompt('### File Tree\n./src/index.ts', 'pnpm test');
    assert.match(prompt, /grep_search/);
    assert.match(prompt, /read_file/);
    assert.match(prompt, /edit_file/);
    assert.match(prompt, /finish_task/);
    assert.match(prompt, /NEVER rewrite whole files/i);
    assert.match(prompt, /NEVER guess file paths/i);
    assert.match(prompt, /pnpm test/);
    assert.match(prompt, /\.\/src\/index\.ts/);
  });

  it('buildDoomLoopPrompt and buildVerificationFailedPrompt include required guidance', () => {
    const doom = buildDoomLoopPrompt('edit_file', 'not found');
    assert.match(doom, /assumption was wrong/i);
    assert.match(doom, /different approach/i);
    assert.match(doom, /edit_file/);

    const verify = buildVerificationFailedPrompt('pnpm test', 1, 'Expected 2, got 3');
    assert.match(verify, /without weakening/i);
    assert.match(verify, /Expected 2, got 3/);
  });
});

describe('RunCompletedEvent git diff capture', () => {
  it('attaches diff and changedFiles after verification passes', async () => {
    const repoDir = await mkdtemp(path.join(tmpdir(), 'ai-diff-repo-'));
    try {
      await execFileAsync('git', ['init'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir });
      await writeFile(path.join(repoDir, 'math.js'), 'export const value = 1;\n', 'utf8');
      await execFileAsync('git', ['add', 'math.js'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

      const sandbox = new LocalTempSandbox({ repo: repoDir });
      const events: StepEvent[] = [];
      const runner = new AgentRunner({
        sandbox,
        llm: new MockLLMClient([
          {
            thought: 'Patch value from 1 to 2.',
            model: 'mock/sprint2',
            usage: { inputTokens: 100, outputTokens: 20 },
            toolCalls: [
              {
                id: 'e1',
                name: 'edit_file',
                args: {
                  path: 'math.js',
                  search: 'export const value = 1;',
                  replace: 'export const value = 2;',
                },
              },
            ],
          },
          {
            thought: 'Finish after editing.',
            model: 'mock/sprint2',
            usage: { inputTokens: 120, outputTokens: 15 },
            toolCalls: [
              { id: 'f1', name: 'finish_task', args: { summary: 'Updated value to 2.' } },
            ],
          },
        ]),
        repo: repoDir,
        task: 'Update value to 2',
        verifyCommand: 'exit 0',
      });
      runner.emitter.on('event', (ev) => events.push(ev));

      const result = await runner.run();
      assert.equal(result.status, 'completed');

      const completed = events.find((e) => e.type === 'run_completed');
      assert.ok(completed && completed.type === 'run_completed');
      assert.ok(completed.gitDiff);
      assert.deepEqual(completed.gitDiff.changedFiles, ['math.js']);
      assert.match(completed.gitDiff.diff, /-export const value = 1;/);
      assert.match(completed.gitDiff.diff, /\+export const value = 2;/);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});

describe('publishPullRequest', () => {
  it('creates branch ai/run-<id>, commits, pushes, and opens a GitHub PR via fetch', async () => {
    const execCalls: string[] = [];
    const mockSandbox: SandboxProvider = {
      kind: 'local',
      workdir: '/tmp/mock',
      async start() {},
      async exec(cmd): Promise<ExecResult> {
        execCalls.push(cmd);
        if (cmd === 'git remote get-url origin') {
          return {
            exitCode: 0,
            stdout: 'https://github.com/acme/demo-repo.git\n',
            stderr: '',
            timedOut: false,
            durationMs: 1,
          };
        }
        return { exitCode: 0, stdout: '', stderr: '', timedOut: false, durationMs: 1 };
      },
      async readFile() {
        return '';
      },
      async writeFile() {},
      async destroy() {},
    };

    let fetchUrl = '';
    let fetchInit: RequestInit | undefined;
    const mockFetch: typeof fetch = async (url, init) => {
      fetchUrl = String(url);
      fetchInit = init;
      return new Response(
        JSON.stringify({ number: 42, html_url: 'https://github.com/acme/demo-repo/pull/42' }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const pr = await publishPullRequest({
      sandbox: mockSandbox,
      runId: 'abc123',
      task: 'Fix off-by-one bug',
      summary: 'Adjusted loop bound in math.js.',
      changedFiles: ['math.js'],
      verifyCommand: 'pnpm test',
      verifyPassed: true,
      totalTokens: { input: 220, output: 35 },
      githubToken: 'ghp_test_token',
      fetchImpl: mockFetch,
    });

    assert.equal(pr.branch, 'ai/run-abc123');
    assert.equal(pr.prNumber, 42);
    assert.equal(pr.prUrl, 'https://github.com/acme/demo-repo/pull/42');

    assert.ok(execCalls.some((c) => c.includes('git checkout -B') && c.includes('ai/run-abc123')));
    assert.ok(execCalls.includes('git add -A'));
    assert.ok(execCalls.some((c) => c.startsWith('git commit -m ')));
    assert.ok(execCalls.some((c) => c.includes('git push -u origin') && c.includes('ai/run-abc123')));

    assert.equal(fetchUrl, 'https://api.github.com/repos/acme/demo-repo/pulls');
    assert.equal(fetchInit?.method, 'POST');
    const body = JSON.parse(String(fetchInit?.body)) as { head: string; body: string };
    assert.equal(body.head, 'ai/run-abc123');
    assert.match(body.body, /Fix off-by-one bug/);
    assert.match(body.body, /Adjusted loop bound in math\.js\./);
    assert.match(body.body, /math\.js/);
    assert.match(body.body, /pnpm test.*PASS/);
    assert.match(body.body, /220 input \/ 35 output/);
  });
});
