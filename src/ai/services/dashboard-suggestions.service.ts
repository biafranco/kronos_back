import { Injectable } from '@nestjs/common';
import { Prisma, type AISuggestion } from '@prisma/client';
import { DateTime } from 'luxon';
import { randomInt } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service.js';
import { aiActionSchema, type AIAction } from '../schemas/ai-action.schema.js';

export const dashboardLimit = 3;
const week = 7 * 86_400_000;
const leaseSeconds = 90;

type Proposal = Pick<
  AISuggestion,
  'type' | 'taskId' | 'payload' | 'title' | 'reason' | 'evidence'
>;
type Reference = {
  taskId?: string | null;
  habitId?: string | null;
  goalId?: string | null;
};
type GenerationLease = { key: string; token: number; deadline: number };
type Period = { startsAt: string | Date; endsAt: string | Date };

function normalize(value: string) {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function reference(value: Reference) {
  return value.taskId
    ? `task:${value.taskId}`
    : value.habitId
      ? `habit:${value.habitId}`
      : value.goalId
        ? `goal:${value.goalId}`
        : '';
}

function times(value: Period) {
  return [new Date(value.startsAt).getTime(), new Date(value.endsAt).getTime()];
}

function blockKey(block: Period & Reference) {
  return JSON.stringify([reference(block), ...times(block)]);
}

function actionKey(action: AIAction, reason: string) {
  const { type, taskId } = action;
  switch (action.type) {
    case 'CREATE_ACTIVITY': {
      const { payload } = action;
      if (payload.kind === 'event') {
        return JSON.stringify([
          type,
          payload.kind,
          normalize(payload.title),
          ...times(payload),
        ]);
      }
      return JSON.stringify([
        type,
        payload.kind,
        normalize(payload.kind === 'habit' ? payload.name : payload.title),
      ]);
    }
    case 'DECOMPOSITION':
      return JSON.stringify([
        type,
        taskId,
        action.payload.subtasks.map((item) => normalize(item.title)).sort(),
      ]);
    case 'PRIORITIZATION':
      return JSON.stringify([type, taskId, action.payload.priority]);
    case 'DAILY_PLAN':
    case 'WEEKLY_PLAN':
      return JSON.stringify([
        'PLAN',
        action.payload.blocks.map(blockKey).sort(),
      ]);
    case 'RESCHEDULE':
      return JSON.stringify([
        type,
        action.payload.kind,
        action.payload.id,
        ...times(action.payload),
      ]);
    case 'NEXT_ACTION':
      return JSON.stringify([type, taskId]);
    default:
      return JSON.stringify([type, taskId, normalize(reason)]);
  }
}

function parse(proposal: Proposal) {
  const { type, taskId, payload } = proposal;
  const result = aiActionSchema.safeParse({ type, taskId, payload });
  return result.success ? result.data : undefined;
}

@Injectable()
export class DashboardSuggestionsService {
  constructor(private readonly prisma: PrismaService) {}

  async claim(userId: string): Promise<GenerationLease | null> {
    const key = `dashboard-generation:${userId}`;
    const token = randomInt(1, 2_147_483_647);
    const now = Math.floor(Date.now() / 1000);
    const acquired = await this.prisma.$executeRaw`
      INSERT INTO "AIRateLimit" ("key", "window", "count") VALUES (${key}, ${now + leaseSeconds}, ${token})
      ON CONFLICT ("key") DO UPDATE SET "window" = EXCLUDED."window", "count" = EXCLUDED."count"
      WHERE "AIRateLimit"."window" <= ${now}
    `;
    return acquired ? { key, token, deadline: now + leaseSeconds } : null;
  }

  async release(
    lease: NonNullable<
      Awaited<ReturnType<DashboardSuggestionsService['claim']>>
    >,
  ) {
    await this.prisma.aIRateLimit.updateMany({
      where: { key: lease.key, count: lease.token, window: lease.deadline },
      data: { window: 0 },
    });
  }

  async publish(
    userId: string,
    timezone: string,
    lease: NonNullable<
      Awaited<ReturnType<DashboardSuggestionsService['claim']>>
    >,
    proposals: Prisma.AISuggestionUncheckedCreateWithoutMessageInput[],
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Lock the lease row and verify that this request still owns it.
      const owned = await tx.aIRateLimit.updateMany({
        where: {
          key: lease.key,
          count: lease.token,
          window: { equals: lease.deadline, gt: Math.floor(Date.now() / 1000) },
        },
        data: { count: lease.token },
      });
      const current = await this.collect(userId, timezone, tx);
      if (!owned.count || current.items.length >= dashboardLimit)
        return current.items;
      const candidates: Prisma.AISuggestionCreateManyInput[] = [];
      const keys = new Set(current.keys);
      const capacity = dashboardLimit - current.items.length;
      for (const proposal of proposals) {
        const evaluated = current.evaluate({
          type: proposal.type,
          taskId: proposal.taskId ?? null,
          title: proposal.title,
          reason: proposal.reason,
          evidence: proposal.evidence as Prisma.JsonValue,
          payload: proposal.payload as Prisma.JsonValue,
        });
        if (!evaluated || keys.has(evaluated.key)) continue;
        keys.add(evaluated.key);
        candidates.push({ ...proposal, userId, evidence: evaluated.evidence });
        if (candidates.length === capacity) break;
      }
      const created = candidates.length
        ? await tx.aISuggestion.createManyAndReturn({ data: candidates })
        : [];
      return [...current.items, ...created];
    });
  }

  async collect(
    userId: string,
    timezone: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const now = new Date();
    const today = DateTime.fromJSDate(now, { zone: timezone }).toISODate()!;
    const [pending, history, tasks, habits, goals, events, entries] =
      await Promise.all([
        db.aISuggestion.findMany({
          where: { userId, status: 'PENDING', expiresAt: { gt: now } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
        db.aISuggestion.findMany({
          where: {
            userId,
            OR: [
              { status: 'ACCEPTED' },
              {
                status: 'REJECTED',
                resolvedAt: { gte: new Date(now.getTime() - week) },
              },
            ],
          },
          select: {
            type: true,
            taskId: true,
            payload: true,
            title: true,
            reason: true,
            evidence: true,
          },
        }),
        db.task.findMany({
          where: {
            userId,
            archivedAt: null,
            status: { in: ['PENDING', 'IN_PROGRESS'] },
          },
          select: {
            id: true,
            title: true,
            priority: true,
            subtasks: { select: { title: true } },
          },
        }),
        db.habit.findMany({
          where: {
            userId,
            archivedAt: null,
            OR: [{ endDate: null }, { endDate: { gte: new Date(today) } }],
          },
          select: { id: true, name: true, startDate: true, endDate: true },
        }),
        db.goal.findMany({
          where: { userId, archivedAt: null, completedAt: null },
          select: { id: true, title: true },
        }),
        db.event.findMany({
          where: { userId, endsAt: { gt: now } },
          select: { id: true, title: true, startsAt: true, endsAt: true, revision: true },
        }),
        db.calendarEntry.findMany({
          where: { userId, endsAt: { gt: now } },
          select: {
            id: true,
            startsAt: true,
            endsAt: true,
            revision: true,
            taskId: true,
            habitId: true,
            goalId: true,
          },
        }),
      ]);

    const taskById = new Map(tasks.map((task) => [task.id, task]));
    const habitById = new Map(habits.map((habit) => [habit.id, habit]));
    const eventById = new Map(events.map((event) => [event.id, event]));
    const entryById = new Map(entries.map((entry) => [entry.id, entry]));
    const labels = new Map<string, string>([
      ...tasks.map((task) => [`task:${task.id}`, task.title] as const),
      ...goals.map((goal) => [`goal:${goal.id}`, goal.title] as const),
      ...habits.map((habit) => [`habit:${habit.id}`, habit.name] as const),
    ]);
    const scheduled = new Set(entries.map(blockKey));
    const names = {
      task: new Set(tasks.map((task) => normalize(task.title))),
      goal: new Set(goals.map((goal) => normalize(goal.title))),
      habit: new Set(habits.map((habit) => normalize(habit.name))),
    };
    const eventKeys = new Set(
      events.map((event) =>
        JSON.stringify([normalize(event.title), ...times(event)]),
      ),
    );

    function validPeriod(period: Period, span = 63) {
      const [start, end] = times(period);
      const first = DateTime.fromMillis(start, { zone: timezone }).startOf(
        'day',
      );
      const last = DateTime.fromMillis(end - 1, { zone: timezone }).startOf(
        'day',
      );
      return (
        start >= now.getTime() &&
        end > start &&
        last.diff(first, 'days').days < span
      );
    }

    const evaluate = (proposal: Proposal) => {
      const action = parse(proposal);
      if (
        !action ||
        !proposal.title.trim() ||
        proposal.title.length > 200 ||
        !proposal.reason.trim() ||
        proposal.reason.length > 2000
      )
        return undefined;
      const matchingLabels: string[] = [];
      let originalPeriod: { startsAt: string; endsAt: string; revision: number } | undefined;
      const task = action.taskId ? taskById.get(action.taskId) : undefined;
      if (action.taskId && !task) return undefined;
      if (task) matchingLabels.push(task.title);

      switch (action.type) {
        case 'PRIORITIZATION':
          if (task?.priority === action.payload.priority) return undefined;
          break;
        case 'DECOMPOSITION': {
          const existing = new Set(
            task?.subtasks.map((subtask) => normalize(subtask.title)),
          );
          const proposed = action.payload.subtasks.map((subtask) =>
            normalize(subtask.title),
          );
          if (
            new Set(proposed).size !== proposed.length ||
            proposed.some((title) => !title || existing.has(title))
          )
            return undefined;
          break;
        }
        case 'CREATE_ACTIVITY': {
          const value = action.payload;
          const name = normalize(
            value.kind === 'habit' ? value.name : value.title,
          );
          if (!name) return undefined;
          if (value.kind === 'event') {
            if (
              !validPeriod(value) ||
              eventKeys.has(JSON.stringify([name, ...times(value)]))
            )
              return undefined;
          } else if (names[value.kind].has(name)) {
            return undefined;
          } else if (value.kind === 'habit') {
            if (
              value.endDate &&
              (value.endDate < today || value.endDate < value.startDate)
            )
              return undefined;
            const hours =
              value.schedules?.map((schedule) => schedule.minuteOfDay) ?? [];
            if (new Set(hours).size !== hours.length) return undefined;
          }
          break;
        }
        case 'DAILY_PLAN':
        case 'WEEKLY_PLAN': {
          const blocks = action.payload.blocks;
          const periods = blocks.map(times).sort((a, b) => a[0] - b[0]);
          if (
            !validPeriod(
              {
                startsAt: new Date(periods[0][0]),
                endsAt: new Date(Math.max(...periods.map(([, end]) => end))),
              },
              action.type === 'DAILY_PLAN' ? 1 : 7,
            )
          )
            return undefined;
          if (
            periods.some(
              ([start], index) => index > 0 && start < periods[index - 1][1],
            )
          )
            return undefined;
          for (const block of blocks) {
            const name = labels.get(reference(block));
            if (!name || !validPeriod(block) || scheduled.has(blockKey(block)))
              return undefined;
            const habit = block.habitId
              ? habitById.get(block.habitId)
              : undefined;
            if (habit) {
              const date = DateTime.fromISO(block.startsAt, {
                zone: timezone,
              }).toISODate()!;
              if (
                date < habit.startDate.toISOString().slice(0, 10) ||
                (habit.endDate &&
                  date > habit.endDate.toISOString().slice(0, 10))
              )
                return undefined;
            }
            matchingLabels.push(name);
          }
          break;
        }
        case 'RESCHEDULE': {
          const value = action.payload;
          const item =
            value.kind === 'event'
              ? eventById.get(value.id)
              : entryById.get(value.id);
          const name =
            item &&
            ('title' in item ? item.title : labels.get(reference(item)));
          if (
            !item ||
            !name ||
            !validPeriod(value) ||
            times(item).every((time, i) => time === times(value)[i])
          )
            return undefined;
          originalPeriod = {
            startsAt: item.startsAt.toISOString(),
            endsAt: item.endsAt.toISOString(),
            revision: item.revision,
          };
          const evidence = proposal.evidence;
          if (
            !evidence ||
            typeof evidence !== 'object' ||
            Array.isArray(evidence)
          )
            return undefined;
          const saved = evidence.originalPeriod;
          if (
            !saved ||
            typeof saved !== 'object' ||
            Array.isArray(saved) ||
            typeof saved.startsAt !== 'string' ||
            typeof saved.endsAt !== 'string' ||
            (saved.revision ?? 0) !== item.revision ||
            Date.parse(saved.startsAt) !== item.startsAt.getTime() ||
            Date.parse(saved.endsAt) !== item.endsAt.getTime()
          )
            return undefined;
          matchingLabels.push(name);
          break;
        }
        case 'ONBOARDING':
          return undefined;
        case 'NEXT_ACTION':
          if (!task) return undefined;
          break;
      }

      return {
        key: actionKey(action, proposal.reason),
        evidence: {
          labels: matchingLabels,
          ...(originalPeriod && { originalPeriod }),
        },
      };
    };

    const keys = new Set(
      history.flatMap((proposal) => {
        const action = parse(proposal);
        return action ? [actionKey(action, proposal.reason)] : [];
      }),
    );
    const items: AISuggestion[] = [];
    for (const proposal of pending) {
      const evaluated = evaluate(proposal);
      if (!evaluated || keys.has(evaluated.key)) continue;
      keys.add(evaluated.key);
      if (items.length < dashboardLimit)
        items.push({ ...proposal, evidence: evaluated.evidence });
    }
    return { items, keys, evaluate };
  }
}
