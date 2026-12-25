# Project Rules

- Use pnpm workspaces, strict TypeScript (`noUncheckedIndexedAccess: true`), and Zod for all tool inputs/outputs.
- `packages/harness` must have ZERO web/Next.js imports and run standalone via CLI.
- All sandbox execution must go through `SandboxProvider`.
- Truncate `run_command` stdout/stderr to first 50 and last 100 lines with a truncation marker.
- Enforce hard budgets: `maxSteps = 20`, `maxConsecutiveFailures = 3`, `commandTimeoutMs = 60000`.
- `finish_task` MUST be rejected unless the latest verification step exited with code `0`.
