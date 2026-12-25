# Autonomous Coding Agent Harness

A standalone, strict-TypeScript agent harness (`packages/harness`), pluggable sandbox layer (`packages/sandbox`), and Next.js observability control plane (`apps/web`) built as a `pnpm` monorepo.

## Architecture

```mermaid
flowchart LR
  GH["GitHub Webhook\n(issues.labeled / workflow_run)"] --> API["Next.js API Routes\napps/web/src/app/api"]
  UI["Dark-Mode Control Plane\n(Timeline / Diff / Approve)"] --> API
  API --> RM["RunManager\n(HMR-safe singleton + AbortController)"]
  RM --> Store["FileRunStore\n(.data/runs JSONL)"]
  RM --> SSE["SSE Stream\n/api/runs/[id]/stream"]
  SSE --> UI
  RM --> Runner["AgentRunner\n(State Machine)"]
  Runner --> Sandbox["SandboxProvider\n(LocalTemp | Docker | E2B)"]
  Runner --> Triage["Low-Noise Triage\n(AUTO_PR | NEEDS_APPROVAL | SILENT_LOG)"]
  Triage --> PR["GitHub PR Publisher\n(Auto or Human-Approved)"]
```

## Core Harness Engineering Decisions

- **Strict State Machine & Budgets:** `idle → starting → thinking → executing_tool → verifying → resetting → completed | failed`, with hard limits (`maxSteps = 20`, `maxConsecutiveFailures = 3`, `commandTimeoutMs = 60000`).
- **Repo Map at Start:** Generates a bounded tree (150 entries, skipping `.git`, `node_modules`, `dist`, `.next`, `coverage`) plus root `package.json` scripts so the agent skips blind exploration turns.
- **Rolling Context Compaction:** Keeps the last 5 tool outputs in full and compresses older tool outputs into 1-line summaries.
- **Truncated Shell Output:** `run_command` caps stdout/stderr to the first 50 and last 100 lines with an explicit truncation marker.
- **Doom-Loop Detection:** Three identical consecutive failures trigger a `doom_loop_detected` event and inject a reset prompt forcing a different approach.
- **Verification Gate:** `finish_task` is rejected unless the configured verification command exits with code `0`.
- **Untracked-Safe Git Diffs:** Runs `git add -N .` before `git diff` so newly created files are always captured on `RunCompletedEvent`.
- **Low-Noise Triage:** Pure Zod-validated evaluator classifies runs into `AUTO_PR` (clean, small verified diff), `NEEDS_APPROVAL` (sensitive paths or `> 5` changed files), or `SILENT_LOG` (failed/aborted).
- **Pluggable Sandboxes:** `LocalTempSandbox` (zero-dep `/tmp` isolation), `DockerSandbox` (no host bind mounts, `docker cp`, `--network none`), and `E2BSandbox` (remote cloud sandbox via `E2B_API_KEY`).

## Quickstart

```bash
# 1. Install dependencies
pnpm install

# 2. Run the one-command demo (fixes a real failing test in a temp repo)
# Uses OpenRouter if OPENROUTER_API_KEY is set, otherwise runs deterministically in mock mode
pnpm demo

# 3. Launch the Control Plane dashboard
pnpm --filter @ai/web dev
```

### CLI Usage

```bash
# Local mock run (no API credits)
pnpm harness --repo . --task "Inspect repo" --verify "echo ok" --mock

# Real run with Docker or E2B cloud sandbox + PR publishing
OPENROUTER_API_KEY=... GITHUB_TOKEN=... \
  pnpm harness --repo https://github.com/org/repo.git \
  --task "Fix failing CI test" \
  --verify "pnpm test" \
  --sandbox e2b \
  --open-pr
```

### Verification

```bash
pnpm typecheck
pnpm build
pnpm test
```

See [`.env.example`](.env.example) for all environment variables.
