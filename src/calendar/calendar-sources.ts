import type { Prisma } from '@prisma/client';
import { DateTime } from 'luxon';
import { overlappingPeriod } from '../shared/utils/agenda-time.js';

const activitySummary = {
  id: true,
  userId: true,
  description: true,
  categoryId: true,
  archivedAt: true,
  origin: true,
} as const;
const taskSummary = {
  ...activitySummary,
  title: true,
  status: true,
  completedAt: true,
} as const;
const goalSummary = {
  ...activitySummary,
  title: true,
  completedAt: true,
} as const;
const habitSummary = { ...activitySummary, name: true } as const;

export async function readCalendarSources(
  db: Prisma.TransactionClient,
  userId: string,
  from: DateTime,
  until: DateTime,
  toDate: string,
) {
  const startDate = from.toJSDate();
  const endDate = until.toJSDate();
  const lookbackDate = from.minus({ days: 2 }).toISODate()!;
  const filteredLogs = {
    where: {
      date: {
        gte: new Date(lookbackDate + 'T00:00:00Z'),
        lte: new Date(toDate + 'T00:00:00Z'),
      },
      completedAt: { not: null },
    },
    select: { date: true, completedAt: true },
  } as const;
  const [events, entries, tasks, habits, goals] = await Promise.all([
    db.event.findMany({
      where: {
        userId,
        ...overlappingPeriod(startDate, endDate),
      },
      select: {
        id: true,
        title: true,
        description: true,
        startsAt: true,
        endsAt: true,
        allDay: true,
        categoryId: true,
        revision: true,
        origin: true,
      },
    }),

    db.calendarEntry.findMany({
      where: {
        userId,
        ...overlappingPeriod(startDate, endDate),
      },
      select: {
        id: true,
        startsAt: true,
        endsAt: true,
        origin: true,
        revision: true,
        task: { select: taskSummary },
        habit: {
          select: { ...habitSummary, logs: filteredLogs },
        },
        goal: { select: goalSummary },
      },
    }),

    db.task.findMany({
      where: {
        userId,
        archivedAt: null,
        status: { not: 'CANCELLED' },
        dueAt: {
          gte: startDate,
          lt: endDate,
        },
      },
      select: { ...taskSummary, dueAt: true, estimatedMinutes: true },
    }),

    db.habit.findMany({
      where: {
        userId,
        archivedAt: null,
        startDate: {
          lte: new Date(`${toDate}T00:00:00.000Z`),
        },
        OR: [
          { endDate: null },
          {
            endDate: {
              gte: new Date(`${lookbackDate}T00:00:00.000Z`),
            },
          },
        ],
      },
      select: {
        ...habitSummary,
        startDate: true,
        endDate: true,
        weekdays: true,
        schedules: {
          select: { id: true, minuteOfDay: true, durationMinutes: true },
        },
        logs: filteredLogs,
      },
    }),

    db.goal.findMany({
      where: {
        userId,
        archivedAt: null,
        dueAt: {
          gte: startDate,
          lt: endDate,
        },
      },
      select: { ...goalSummary, dueAt: true },
    }),
  ]);

  // Blocks can start earlier than the recurrence lookback. Load only their
  // exact completion dates so projection agrees across day and month queries.
  const earlier = new Map<string, { habitId: string; date: Date }>();
  for (const entry of entries) {
    if (!entry.habit) continue;
    const date = DateTime.fromJSDate(entry.startsAt, {
      zone: from.zone,
    }).toISODate()!;
    if (date < lookbackDate) {
      earlier.set(`${entry.habit.id}:${date}`, {
        habitId: entry.habit.id,
        date: new Date(date + 'T00:00:00Z'),
      });
    }
  }
  const oldLogs = earlier.size
    ? await db.habitLog.findMany({
        where: { OR: [...earlier.values()], completedAt: { not: null } },
        select: { habitId: true, date: true },
      })
    : [];
  const completedEarlier = new Set(
    oldLogs.map(
      (log) => `${log.habitId}:${log.date.toISOString().slice(0, 10)}`,
    ),
  );

  return { events, entries, tasks, habits, goals, completedEarlier };
}

export type CalendarSources = Awaited<ReturnType<typeof readCalendarSources>>;
