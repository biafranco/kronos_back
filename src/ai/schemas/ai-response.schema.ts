import { z } from 'zod';

export const suggestionTypeSchema = z.enum([
  'DECOMPOSITION',
  'PRIORITIZATION',
  'DAILY_PLAN',
  'WEEKLY_PLAN',
  'INSIGHT',
  'NEXT_ACTION',
  'RESCHEDULE',
  'CREATE_ACTIVITY',
  'ONBOARDING',
]);

export const aiSuggestionSchema = z.object({
  type: suggestionTypeSchema,
  title: z.string().min(1).max(200),
  reason: z.string().min(1).max(2000),
  taskId: z.string().uuid().nullable(),
  payload: z.record(z.string(), z.unknown()),
});

export const aiResponseSchema = z.object({
  content: z.string().min(1).max(12000),
  suggestions: z.array(aiSuggestionSchema).max(10),
});

export type AIResponse = z.infer<typeof aiResponseSchema>;

export type AISuggestionResponse = z.infer<typeof aiSuggestionSchema>;
