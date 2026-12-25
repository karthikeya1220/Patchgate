import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { LocalTempSandbox } from '@ai/sandbox';
import {
  AgentRunner,
  MockLLMClient,
  compactMessages,
  editFileTool,
  grepSearchTool,
  listFilesTool,
  readFileTool,
  runCommandTool,
  truncateOutput,
  type ChatMessage,
  type StepEvent,
} from './index.js';

describe('truncateOutput', () => {
  it('truncates to first 50 and last 100 lines with a marker', () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line-${i + 1}`);
    const result = truncateOutput(lines.join('\n'));
    assert.equal(result.truncated, true);
    assert.match(result.text, /truncated 50 lines/);
    assert.match(result.text, /line-1\n/);
    assert.match(result.text, /line-50\n/);
    assert.doesNotMatch(result.text, /\nline-51\n/);
    assert.match(result.text, /line-101\n/);
    assert.match(result.text, /line-200$/);
  });

  it('leaves output <= 150 lines untouched', () => {
    const text = Array.from({ length: 150 }, (_, i) => `L${i + 1}`).join('\n');
    const result = truncateOutput(text);
    assert.equal(result.truncated, false);
    assert.equal(result.text, text);
  });
});

describe('compactMessages', () => {
  it('keeps the last 5 tool outputs in full and compresses older ones', () => {
    const messages: ChatMessage[] = [];
    for (let i = 1; i <= 7; i++) {
      messages.push({
        role: 'tool',
        toolCallId: `t${i}`,
        toolName: 'run_command',
        content: `Output ${i}\nline two\nline three`,
        ok: true,
      });
    }

    const compacted = compactMessages(messages, 5);
    assert.equal(compacted.length, 7);
    assert.match(compacted[0]!.role === 'tool' ? compacted[0]!.content : '', /^\[compacted run_command/);
    assert.match(compacted[1]!.role === 'tool' ? compacted[1]!.content : '', /^\[compacted run_command/);
    for (let i = 2; i < 7; i++) {
      const msg = compacted[i]!;
      assert.equal(msg.role, 'tool');
      assert.equal(msg.content, `Output ${i + 1}\nline two\nline three`);
    }
  });
});

describe('sandbox tools', () => {
  it('supports list_files, read_file, grep_search, edit_file, and run_command', async () => {
    const repoDir = await mkdtemp(path.join(tmpdir(), 'ai-tools-repo-'));
    try {
      await writeFile(
        path.join(repoDir, 'app.ts'),
        ['const a = 1;', 'const b = 2;', 'const c = 3;', 'export const sum = a + b + c;'].join('\n'),
        'utf8',
      );

      const sandbox = new LocalTempSandbox({ repo: repoDir });
      await sandbox.start();
      try {
        const listed = await listFilesTool(sandbox, {});
        assert.equal(listed.ok, true);
        assert.ok(listed.files.some((f) => f.endsWith('app.ts')));

        const read = await readFileTool(sandbox, { path: 'app.ts', startLine: 2, endLine: 3 });
        assert.equal(read.ok, true);
        assert.equal(read.output, '2: const b = 2;\n3: const c = 3;');

        const grep = await grepSearchTool(sandbox, { query: 'const sum' });
        assert.equal(grep.ok, true);
        assert.equal(grep.matches.length, 1);

        const edited = await editFileTool(sandbox, {
          path: 'app.ts',
          search: 'const b = 2;',
          replace: 'const b = 20;',
        });
        assert.equal(edited.ok, true);

        const missEdit = await editFileTool(sandbox, {
          path: 'app.ts',
          search: 'does not exist',
          replace: 'x',
        });
        assert.equal(missEdit.ok, false);

        const cmd = await runCommandTool(sandbox, {
          command: 'node -e "for (let i = 1; i <= 180; i++) console.log(i)"',
        });
        assert.equal(cmd.ok, true);
        assert.equal(cmd.truncated, true);
        assert.match(cmd.output, /truncated 30 lines/);
      } finally {
        await sandbox.destroy();
      }
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});

describe('AgentRunner', () => {
  it('detects doom loop after 3 identical consecutive failures and passes verification gate', async () => {
    const repoDir = await mkdtemp(path.join(tmpdir(), 'ai-runner-repo-'));
    try {
      await writeFile(path.join(repoDir, 'index.js'), 'console.log("hi");\n', 'utf8');

      const events: StepEvent[] = [];
      const sandbox = new LocalTempSandbox({ repo: repoDir });
      const runner = new AgentRunner({
        sandbox,
        llm: new MockLLMClient(),
        repo: repoDir,
        task: 'Demo sprint 1 loop',
        verifyCommand: 'exit 0',
      });
      runner.emitter.on('event', (ev) => events.push(ev));

      const result = await runner.run();
      assert.equal(result.status, 'completed');
      assert.ok(result.totalTokens);
      assert.ok(result.totalTokens.input > 0);
      assert.ok(events.some((e) => e.type === 'doom_loop_detected'));
      assert.ok(
        events.some(
          (e) => e.type === 'verification_completed' && e.passed && e.exitCode === 0,
        ),
      );
      const modelEvent = events.find((e) => e.type === 'model_response');
      assert.ok(modelEvent && modelEvent.type === 'model_response');
      assert.ok(Array.isArray(modelEvent.toolCalls));
      assert.equal(modelEvent.model, 'mock/sprint1-scripted');
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  it('rejects finish_task when verification command exits non-zero', async () => {
    const repoDir = await mkdtemp(path.join(tmpdir(), 'ai-verify-fail-'));
    try {
      await writeFile(path.join(repoDir, 'a.txt'), 'ok', 'utf8');
      const sandbox = new LocalTempSandbox({ repo: repoDir });
      const events: StepEvent[] = [];
      const runner = new AgentRunner({
        sandbox,
        llm: new MockLLMClient([
          {
            thought: 'Try finishing before verification passes.',
            model: 'mock/test',
            usage: { inputTokens: 10, outputTokens: 5 },
            toolCalls: [{ id: 'f1', name: 'finish_task', args: { summary: 'done?' } }],
          },
        ]),
        repo: repoDir,
        task: 'Must fail verification',
        verifyCommand: 'exit 1',
        maxSteps: 2,
      });
      runner.emitter.on('event', (ev) => events.push(ev));

      const result = await runner.run();
      assert.equal(result.status, 'failed');
      assert.ok(
        events.some(
          (e) => e.type === 'verification_completed' && !e.passed && e.exitCode === 1,
        ),
      );
      assert.ok(
        events.some(
          (e) => e.type === 'tool_completed' && e.toolName === 'finish_task' && !e.ok,
        ),
      );
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});
