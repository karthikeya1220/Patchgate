import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AgentRunner,
  MockLLMClient,
  OpenRouterClient,
  evaluateTriage,
  type LLMClient,
  type StepEvent,
} from '../packages/harness/src/index.js';
import { LocalTempSandbox } from '../packages/sandbox/src/index.js';

const execFileAsync = promisify(execFile);

function formatEvent(event: StepEvent): string {
  const prefix = `[step ${event.step}/${event.maxSteps}] [${event.state}]`;
  switch (event.type) {
    case 'run_started':
      return `${prefix} RUN_STARTED verify="${event.verifyCommand ?? 'none'}"`;
    case 'model_response':
      return `${prefix} MODEL calls=[${event.toolCalls.map((c) => c.name).join(', ')}]${
        event.usage ? ` (${event.usage.inputTokens}in/${event.usage.outputTokens}out)` : ''
      }`;
    case 'tool_completed':
      return `${prefix} TOOL ${event.toolName} ${event.ok ? 'OK' : 'FAIL'} (${event.durationMs}ms)`;
    case 'doom_loop_detected':
      return `${prefix} DOOM_LOOP ${event.toolName} -> reset injected`;
    case 'verification_completed':
      return `${prefix} VERIFY "${event.command}" ${event.passed ? 'PASS' : 'FAIL'} (exit ${event.exitCode})`;
    case 'run_completed':
      return `${prefix} RUN_COMPLETED summary="${event.summary}"`;
    case 'run_failed':
      return `${prefix} RUN_FAILED (${event.reason}) ${event.message}`;
    default:
      return '';
  }
}

function createDemoLLM(): { llm: LLMClient; mode: 'openrouter' | 'mock' } {
  if (process.env['OPENROUTER_API_KEY']) {
    return { llm: new OpenRouterClient(), mode: 'openrouter' };
  }

  const llm = new MockLLMClient([
    {
      thought: 'Read src/math.ts to inspect the buggy add() implementation.',
      model: 'mock/demo',
      usage: { inputTokens: 140, outputTokens: 28 },
      toolCalls: [
        {
          id: 'demo_1',
          name: 'read_file',
          args: { path: 'src/math.ts', startLine: 1, endLine: 20 },
        },
      ],
    },
    {
      thought: 'Fix the subtraction bug in add() using an exact search/replace patch.',
      model: 'mock/demo',
      usage: { inputTokens: 210, outputTokens: 36 },
      toolCalls: [
        {
          id: 'demo_2',
          name: 'edit_file',
          args: {
            path: 'src/math.ts',
            search: 'return a - b;',
            replace: 'return a + b;',
          },
        },
      ],
    },
    {
      thought: 'Finish the task — AgentRunner will execute pnpm test as the verification gate.',
      model: 'mock/demo',
      usage: { inputTokens: 240, outputTokens: 30 },
      toolCalls: [
        {
          id: 'demo_3',
          name: 'finish_task',
          args: { summary: 'Fixed add() in src/math.ts so it returns a + b instead of a - b.' },
        },
      ],
    },
  ]);

  return { llm, mode: 'mock' };
}

async function main(): Promise<void> {
  const repoDir = await mkdtemp(path.join(tmpdir(), 'ai-demo-repo-'));
  try {
    await mkdir(path.join(repoDir, 'src'), { recursive: true });
    await writeFile(
      path.join(repoDir, 'package.json'),
      JSON.stringify(
        {
          name: 'ai-harness-demo',
          private: true,
          type: 'module',
          scripts: {
            test: 'node --test src/math.test.ts',
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    await writeFile(
      path.join(repoDir, 'src', 'math.ts'),
      'export function add(a: number, b: number): number {\n  return a - b;\n}\n',
      'utf8',
    );
    await writeFile(
      path.join(repoDir, 'src', 'math.test.ts'),
      [
        "import assert from 'node:assert/strict';",
        "import { test } from 'node:test';",
        "import { add } from './math.ts';",
        '',
        "test('add returns sum of two numbers', () => {",
        '  assert.equal(add(2, 3), 5);',
        '});',
        '',
      ].join('\n'),
      'utf8',
    );

    await execFileAsync('git', ['init'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.email', 'demo@example.com'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.name', 'Demo User'], { cwd: repoDir });
    await execFileAsync('git', ['add', '.'], { cwd: repoDir });
    await execFileAsync('git', ['commit', '-m', 'chore: initial buggy math util'], { cwd: repoDir });

    const { llm, mode } = createDemoLLM();
    if (mode === 'mock') {
      console.log('================================================================');
      console.log(' DEMO MODE: OPENROUTER_API_KEY not set — using MockLLMClient');
      console.log(' Set OPENROUTER_API_KEY to run with a live LLM.');
      console.log('================================================================\n');
    } else {
      console.log('DEMO MODE: Using OpenRouterClient (live LLM)\n');
    }

    const sandbox = new LocalTempSandbox({ repo: repoDir });
    let verifyPassed: boolean | undefined;

    const runner = new AgentRunner({
      sandbox,
      llm,
      repo: repoDir,
      task: 'Fix the failing test in src/math.test.ts by correcting the bug in src/math.ts.',
      verifyCommand: 'pnpm test',
    });

    runner.emitter.on('event', (event) => {
      if (event.type === 'verification_completed') {
        verifyPassed = event.passed;
      }
      const line = formatEvent(event);
      if (line) console.log(line);
    });

    const result = await runner.run();
    const triage = evaluateTriage({
      status: result.status,
      verifyPassed,
      changedFiles: result.gitDiff?.changedFiles ?? [],
      summary: result.summary,
    });

    console.log('\n--- Demo Summary ---');
    console.log(`Status:       ${result.status}`);
    console.log(`Verification: ${verifyPassed ? 'PASS' : 'FAIL'}`);
    console.log(`Triage:       ${triage.decision} (${triage.reasons.join(' ')})`);
    console.log(
      `Tokens:       ${result.totalTokens ? `${result.totalTokens.input} in / ${result.totalTokens.output} out` : 'N/A'}`,
    );
    console.log(`Changed:      ${result.gitDiff?.changedFiles.join(', ') || '(none)'}`);
    if (result.gitDiff?.diff) {
      console.log('\n--- Git Diff ---');
      console.log(result.gitDiff.diff.trimEnd());
    }

    process.exitCode = result.status === 'completed' ? 0 : 1;
  } finally {
    await rm(repoDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
