import { z } from 'zod';

export const TriageDecisionSchema = z.enum([
  'AUTO_PR',
  'NEEDS_APPROVAL',
  'SILENT_LOG',
]);

export type TriageDecision = z.infer<typeof TriageDecisionSchema>;

export const TriagePolicySchema = z.object({
  maxAutoPrFiles: z.number().int().min(0).default(5),
  sensitivePathPatterns: z
    .array(z.string().min(1))
    .default(['.github/', 'auth', '.env', 'package.json', 'pnpm-lock.yaml']),
});

export type TriagePolicy = z.infer<typeof TriagePolicySchema>;

export const DEFAULT_TRIAGE_POLICY: TriagePolicy = TriagePolicySchema.parse({});

export const TriageInputSchema = z.object({
  status: z.enum(['completed', 'failed']),
  verifyPassed: z.boolean().optional(),
  changedFiles: z.array(z.string()).default([]),
  summary: z.string().optional(),
});

export type TriageInput = z.infer<typeof TriageInputSchema>;

export const TriageResultSchema = z.object({
  decision: TriageDecisionSchema,
  reasons: z.array(z.string()),
});

export type TriageResult = z.infer<typeof TriageResultSchema>;

/**
 * Pure, Zod-validated low-noise triage evaluator.
 * - Failed/aborted runs (or unverified failures) -> SILENT_LOG
 * - Passed runs touching sensitive paths or exceeding maxAutoPrFiles -> NEEDS_APPROVAL
 * - Passed runs with clean, small diffs -> AUTO_PR
 */
export function evaluateTriage(
  rawInput: TriageInput,
  rawPolicy: Partial<TriagePolicy> = {},
): TriageResult {
  const input = TriageInputSchema.parse(rawInput);
  const policy = TriagePolicySchema.parse(rawPolicy);

  if (input.status !== 'completed') {
    return TriageResultSchema.parse({
      decision: 'SILENT_LOG',
      reasons: [
        input.summary
          ? `Run did not complete cleanly: ${input.summary}`
          : 'Run failed or was aborted.',
      ],
    });
  }

  if (input.verifyPassed === false) {
    return TriageResultSchema.parse({
      decision: 'SILENT_LOG',
      reasons: ['Verification did not pass.'],
    });
  }

  const reasons: string[] = [];

  if (input.changedFiles.length > policy.maxAutoPrFiles) {
    reasons.push(
      `Diff touches ${input.changedFiles.length} files (exceeds auto-PR limit of ${policy.maxAutoPrFiles}).`,
    );
  }

  const matchedPaths = new Set<string>();
  for (const file of input.changedFiles) {
    const lowerFile = file.toLowerCase();
    for (const pattern of policy.sensitivePathPatterns) {
      if (lowerFile.includes(pattern.toLowerCase())) {
        matchedPaths.add(`${file} (matched "${pattern}")`);
      }
    }
  }

  if (matchedPaths.size > 0) {
    reasons.push(
      `Diff touches sensitive path(s): ${Array.from(matchedPaths).join(', ')}.`,
    );
  }

  if (reasons.length > 0) {
    return TriageResultSchema.parse({
      decision: 'NEEDS_APPROVAL',
      reasons,
    });
  }

  return TriageResultSchema.parse({
    decision: 'AUTO_PR',
    reasons: [
      `Clean diff (${input.changedFiles.length} file(s), no sensitive paths) passed verification.`,
    ],
  });
}
