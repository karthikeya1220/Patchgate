#!/usr/bin/env node
import {
  DockerSandbox,
  E2BSandbox,
  LocalTempSandbox,
  isDockerAvailable,
  type SandboxProvider,
} from '@ai/sandbox';
import { AgentRunner } from './agent-runner.js';
import type { StepEvent } from './events.js';
import { publishPullRequest } from './git-publisher.js';
import { MockLLMClient, OpenRouterClient, type LLMClient } from './llm.js';

interface CliArgs {
  repo: string;
  task: string;
  verify?: string;
  sandbox?: 'docker' | 'local' | 'e2b';
  mock: boolean;
  openPr: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  let repo: string | undefined;
  let task: string | undefined;
  let verify: string | undefined;
  let sandbox: 'docker' | 'local' | 'e2b' | undefined;
  let mock = false;
  let openPr = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--repo') {
      repo = argv[++i];
    } else if (arg === '--task') {
      task = argv[++i];
    } else if (arg === '--verify') {
      verify = argv[++i];
    } else if (arg === '--sandbox') {
      const value = argv[++i];
      if (value !== 'docker' && value !== 'local' && value !== 'e2b') {
        throw new Error(`Invalid --sandbox value "${value}". Expected "docker", "local", or "e2b".`);
      }
      sandbox = value;
    } else if (arg === '--mock') {
      mock = true;
    } else if (arg === '--open-pr') {
      openPr = true;
    } else if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!repo || !task) {
    throw new Error('Missing required flags: --repo <local-path-or-git-url> --task "<prompt>"');
  }

  return { repo, task, verify, sandbox, mock, openPr };
}

function printUsage(): void {
  console.log(`Usage:
  ai-harness --repo <local-path-or-git-url> --task "<prompt>" [--verify "<cmd>"] [--sandbox docker|local] [--mock] [--open-pr]

Options:
  --repo     Local repository path or git URL (required)
  --task     Task prompt for the agent (required)
  --verify   Verification command required to exit 0 before finish_task succeeds
  --sandbox  Sandbox backend: docker, local, or e2b (defaults to docker if available, else local)
  --mock     Use deterministic MockLLMClient instead of OpenRouter API
  --open-pr  Commit, push branch ai/run-<id>, and open a GitHub PR (requires GITHUB_TOKEN)`);
}

export function formatStepEvent(event: StepEvent): string {
  const prefix = `[${event.timestamp}] [step ${event.step}/${event.maxSteps}] [${event.state}]`;
  switch (event.type) {
    case 'run_started':
      return `${prefix} RUN_STARTED repo="${event.repo}" verify="${event.verifyCommand ?? 'none'}"`;
    case 'state_changed':
      return `${prefix} STATE ${event.from} -> ${event.to}`;
    case 'model_response': {
      const calls = event.toolCalls.map((tc) => tc.name).join(', ') || '(none)';
      const usage = event.usage
        ? ` tokens=${event.usage.inputTokens}in/${event.usage.outputTokens}out`
        : '';
      const model = event.model ? ` model=${event.model}` : '';
      const thought = event.thought ? ` thought="${event.thought.replace(/\n/g, ' ')}"` : '';
      return `${prefix} MODEL${model}${usage} calls=[${calls}]${thought}`;
    }
    case 'tool_started':
      return `${prefix} TOOL_START ${event.toolName}(${JSON.stringify(event.args)})`;
    case 'tool_completed': {
      const status = event.ok ? 'OK' : 'FAIL';
      const trunc = event.truncated ? ' [truncated]' : '';
      return `${prefix} TOOL_END ${event.toolName} ${status} (${event.durationMs}ms)${trunc}`;
    }
    case 'doom_loop_detected':
      return `${prefix} DOOM_LOOP tool=${event.toolName} failures=${event.consecutiveFailures} -> reset injected`;
    case 'verification_started':
      return `${prefix} VERIFY_START "${event.command}"`;
    case 'verification_completed':
      return `${prefix} VERIFY_END "${event.command}" passed=${event.passed} exitCode=${event.exitCode} (${event.durationMs}ms)`;
    case 'run_completed': {
      const tokens = event.totalTokens
        ? ` totalTokens=${event.totalTokens.input}in/${event.totalTokens.output}out`
        : '';
      return `${prefix} RUN_COMPLETED steps=${event.totalSteps} (${event.durationMs}ms)${tokens} summary="${event.summary}"`;
    }
    case 'run_failed': {
      const tokens = event.totalTokens
        ? ` totalTokens=${event.totalTokens.input}in/${event.totalTokens.output}out`
        : '';
      return `${prefix} RUN_FAILED reason=${event.reason} steps=${event.totalSteps} (${event.durationMs}ms)${tokens} message="${event.message}"`;
    }
  }
}

async function createSandbox(args: CliArgs): Promise<SandboxProvider> {
  const mode =
    args.sandbox ?? ((await isDockerAvailable()) ? 'docker' : 'local');
  if (mode === 'e2b') {
    return new E2BSandbox({ repo: args.repo });
  }
  if (mode === 'docker') {
    return new DockerSandbox({ repo: args.repo });
  }
  return new LocalTempSandbox({ repo: args.repo });
}

function createLLM(mock: boolean): LLMClient {
  if (mock) {
    return new MockLLMClient();
  }
  return new OpenRouterClient();
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const sandbox = await createSandbox(args);
  const llm = createLLM(args.mock);

  console.log(`Using sandbox backend: ${sandbox.kind}`);

  const runner = new AgentRunner({
    sandbox,
    llm,
    repo: args.repo,
    task: args.task,
    verifyCommand: args.verify,
    ...(args.openPr
      ? {
          onBeforeDestroy: async (ctx) => {
            const pr = await publishPullRequest({
              sandbox,
              runId: ctx.runId,
              task: args.task,
              summary: ctx.summary,
              changedFiles: ctx.changedFiles,
              verifyCommand: ctx.verifyCommand,
              verifyPassed: ctx.verifyPassed,
              totalTokens: ctx.totalTokens,
            });
            console.log(`Opened PR #${pr.prNumber} on ${pr.branch}: ${pr.prUrl}`);
          },
        }
      : {}),
  });

  runner.emitter.on('event', (event) => {
    console.log(formatStepEvent(event));
  });

  const result = await runner.run();

  if (result.status === 'completed' && !args.openPr && result.gitDiff) {
    const added = result.gitDiff.diff
      .split('\n')
      .filter((line) => line.startsWith('+') && !line.startsWith('+++')).length;
    const removed = result.gitDiff.diff
      .split('\n')
      .filter((line) => line.startsWith('-') && !line.startsWith('---')).length;
    console.log(
      `Diff summary: ${result.gitDiff.changedFiles.length} file(s) changed, +${added}/-${removed} lines`,
    );
    if (result.gitDiff.changedFiles.length > 0) {
      for (const file of result.gitDiff.changedFiles) {
        console.log(`  - ${file}`);
      }
    }
  }

  process.exitCode = result.status === 'completed' ? 0 : 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
