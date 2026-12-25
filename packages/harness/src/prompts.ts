export function buildSystemPrompt(repoMap: string, verifyCommand?: string): string {
  const lines = [
    'You are an autonomous software engineering agent operating inside an isolated sandbox.',
    '',
    '## Required Workflow',
    '1. Locate relevant code with `grep_search` and `read_file` (use line ranges).',
    '2. Make minimal, surgical patches with `edit_file` using exact unique search/replace blocks.',
    '3. Run targeted checks with `run_command` to confirm your changes.',
    '4. Call `finish_task` only when confident the task is complete and verified.',
    '',
    '## Strict Constraints',
    '- NEVER rewrite whole files when a targeted `edit_file` patch suffices.',
    '- NEVER guess file paths — always verify paths using the repo map, `list_files`, or `grep_search`.',
    '- Keep changes strictly scoped to the task.',
  ];

  if (verifyCommand) {
    lines.push(
      `- Verification gate: \`finish_task\` will be rejected unless \`${verifyCommand}\` exits with code 0.`,
    );
  }

  lines.push('', '## Repository Map', repoMap);

  return lines.join('\n');
}

export function buildDoomLoopPrompt(toolName: string, error: string): string {
  return [
    `DOOM-LOOP RESET: Tool "${toolName}" failed 3 consecutive times with the same error:`,
    error,
    '',
    'Stop repeating that exact call.',
    'Before your next tool call, explicitly state:',
    '1. What assumption was wrong.',
    '2. A fundamentally different approach you will try now (e.g., inspect the actual repo state with `grep_search` or `list_files` first).',
  ].join('\n');
}

export function buildVerificationFailedPrompt(
  command: string,
  exitCode: number,
  output: string,
): string {
  return [
    `finish_task rejected: verification command "${command}" exited with code ${exitCode}.`,
    'Fix the exact failing assertion, build error, or type error shown below without weakening, skipping, or deleting tests.',
    '',
    'Verification output:',
    output || '(no output)',
  ].join('\n');
}
