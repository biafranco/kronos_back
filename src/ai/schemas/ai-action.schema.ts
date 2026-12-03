import { Priority } from '@prisma/client';
import { z } from 'zod';

const id = z.uuid();
const title = z.string().trim().min(1).max(200);
const optionalDescription = z.string().max(4000).optional();
const description = z.string().max(4000).nullable().optional();
const instant = z.iso.datetime({ offset: true });
const deadline = z.union([instant, z.iso.date()]).nullable().optional();
const minutes = z.number().int().min(1).max(1440);
const period = {
  startsAt: instant,
  endsAt: instant,
};

const createActivity = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('task'),
    title,
    description: optionalDescription,
    dueAt: deadline,
    priority: z.enum(Priority).optional(),
    estimatedMinutes: minutes.optional(),
  }),
  z.strictObject({
    kind: z.literal('goal'),
    title,
    description,
    dueAt: deadline,
  }),
  z.strictObject({
    kind: z.literal('event'),
    title,
    description: optionalDescription,
    location: z.string().max(300).optional(),
    allDay: z.boolean().optional(),
    ...period,
  }),
  z.strictObject({
    kind: z.literal('habit'),
    name: title,
    description,
    weekdays: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length),
    startDate: z.iso.date(),
    endDate: z.iso.date().nullable().optional(),
    targetAmount: z.number().min(0.01).max(1_000_000).optional(),
    unit: z.string().max(100).optional(),
    schedules: z
      .array(
        z.strictObject({
          minuteOfDay: z.number().int().min(0).max(1439),
          durationMinutes: minutes,
        }),
      )
      .max(8)
      .optional(),
  }),
]);

const block = z
  .strictObject({
    ...period,
    taskId: id.optional(),
    habitId: id.optional(),
    goalId: id.optional(),
  })
  .refine(
    (value) =>
      [value.taskId, value.habitId, value.goalId].filter(Boolean).length === 1,
  );

const plan = z.strictObject({ blocks: z.array(block).min(1).max(21) });
const noPayload = z.strictObject({});

const variants = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('CREATE_ACTIVITY'),
    taskId: z.null(),
    payload: createActivity,
  }),
  z.strictObject({
    type: z.literal('DECOMPOSITION'),
    taskId: id,
    payload: z.strictObject({
      subtasks: z
        .array(z.strictObject({ title, estimatedMinutes: minutes.optional() }))
        .min(1)
        .max(12),
    }),
  }),
  z.strictObject({
    type: z.literal('PRIORITIZATION'),
    taskId: id,
    payload: z.strictObject({ priority: z.enum(Priority) }),
  }),
  z.strictObject({
    type: z.enum(['DAILY_PLAN', 'WEEKLY_PLAN']),
    taskId: z.null(),
    payload: plan,
  }),
  z.strictObject({
    type: z.literal('RESCHEDULE'),
    taskId: z.null(),
    payload: z.strictObject({
      kind: z.enum(['event', 'entry']),
      id,
      ...period,
    }),
  }),
  z.strictObject({
    type: z.enum(['INSIGHT', 'NEXT_ACTION', 'ONBOARDING']),
    taskId: id.nullable(),
    payload: noPayload,
  }),
]);

export const aiActionSchema = variants;
export type AIAction = z.infer<typeof aiActionSchema>;
