import { z } from "zod";

/**
 * Strict contract for raw action-item output. Production stays lenient
 * (transformActionItemOutput clamps/drops bad fields); evals use this to
 * measure how often the model's output is valid as-is.
 */
export const ActionItemOutputZ = z.object({
  action_items: z.array(z.object({
    text: z.string().trim().min(1),
    owner: z.string().nullable(),
    due_date: z.string().refine((value) => !Number.isNaN(Date.parse(value)), "not a date").nullable(),
    confidence: z.number().min(0).max(1),
  })),
});
