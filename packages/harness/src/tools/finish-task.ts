import { z } from 'zod';

export const FinishTaskInputSchema = z.object({
  summary: z.string().min(1),
});

export const FinishTaskOutputSchema = z.object({
  ok: z.boolean(),
  summary: z.string(),
  output: z.string(),
  error: z.string().optional(),
});

export type FinishTaskInput = z.infer<typeof FinishTaskInputSchema>;
export type FinishTaskOutput = z.infer<typeof FinishTaskOutputSchema>;

export function validateFinishTaskInput(rawInput: unknown): FinishTaskInput {
  return FinishTaskInputSchema.parse(rawInput);
}
