import { DateTime } from 'luxon';
import { durationMinutes } from '../shared/utils/agenda-time.js';
import type { CalendarItem } from './calendar.types.js';
import type { CalendarSources } from './calendar-sources.js';
import { analyzeDay } from './calendar.utils.js';

type ItemInput = Omit<CalendarItem, 'date' | 'conflict' | 'conflictIds'>;
type Window = { from: DateTime; until: DateTime };

const civilStorageDate = (value: Date) => value.toISOString().slice(0, 10);

function* daysBetween(from: DateTime, until: DateTime) {
  for (let day = from; day < until; day = day.plus({ days: 1 }).startOf('day'))
    yield day;
}

function* expandHabit(
  habit: CalendarSources['habits'][number],
  { from, until }: Window,
): Generator<ItemInput> {
  const habitStart = civilStorageDate(habit.startDate);
  const habitEnd = habit.endDate && civilStorageDate(habit.endDate);
  const completedDates = new Set(
    habit.logs
      .filter((log) => log.completedAt)
      .map((log) => civilStorageDate(log.date)),
  );
  const item = {
    entityId: habit.id,
    title: habit.name,
    description: habit.description,
    categoryId: habit.categoryId,
    type: 'habit',
    source: 'RECURRENCE',
    origin: habit.origin,
    revision: null,
  } as const;
  // Up to 1440 elapsed minutes can reach two civil dates ahead when clocks advance.
  for (const day of daysBetween(
    from.minus({ days: 2 }).startOf('day'),
    until,
  )) {
    const date = day.toISODate()!;
    if (
      date < habitStart ||
      (habitEnd && date > habitEnd) ||
      !habit.weekdays.includes(day.weekday % 7)
    )
      continue;
    const occurrence = {
      ...item,
      occurrenceDate: date,
      completed: completedDates.has(date),
    };
    if (!habit.schedules.length) {
      yield {
        ...occurrence,
        id: `habit:${habit.id}:${date}`,
        startsAt: day.toUTC().toISO()!,
        endsAt: null,
        allDay: true,
        durationMinutes: 0,
      };
    }
    for (const schedule of habit.schedules) {
      const local = day.set({
        hour: Math.floor(schedule.minuteOfDay / 60),
        minute: schedule.minuteOfDay % 60,
      });
      // Prefer the earlier instant when the clock repeats. Luxon advances a nonexistent time by the gap.
      const start = DateTime.min(...local.getPossibleOffsets()) ?? local;
      const end = start.plus({ minutes: schedule.durationMinutes });
      if (end <= from) continue;
      yield {
        ...occurrence,
        id: `habit:${habit.id}:${date}:${schedule.id}`,
        startsAt: start.toUTC().toISO()!,
        endsAt: end.toUTC().toISO()!,
        allDay: false,
        durationMinutes: schedule.durationMinutes,
      };
    }
  }
}

function projectEntry(
  entry: CalendarSources['entries'][number],
  userId: string,
  timezone: string,
  completedEarlier: CalendarSources['completedEarlier'],
): ItemInput | undefined {
  const entity = entry.task ?? entry.habit ?? entry.goal;
  if (
    !entity ||
    entity.userId !== userId ||
    entity.archivedAt ||
    entry.task?.status === 'CANCELLED'
  )
    return;
  const date = DateTime.fromJSDate(entry.startsAt, {
    zone: timezone,
  }).toISODate()!;
  const completed = entry.habit
    ? completedEarlier.has(`${entry.habit.id}:${date}`) ||
      entry.habit.logs.some(
        (log) =>
          civilStorageDate(log.date) === date && Boolean(log.completedAt),
      )
    : Boolean(entry.task?.completedAt ?? entry.goal?.completedAt);
  return {
    id: `entry:${entry.id}`,
    entityId: entity.id,
    title: 'title' in entity ? entity.title : entity.name,
    description: entity.description,
    categoryId: entity.categoryId,
    type: entry.task ? 'task' : entry.habit ? 'habit' : 'goal',
    source: 'ENTRY',
    origin: entry.origin,
    revision: entry.revision,
    ...(entry.habit && { occurrenceDate: date }),
    startsAt: entry.startsAt.toISOString(),
    endsAt: entry.endsAt.toISOString(),
    allDay: false,
    completed,
    durationMinutes: durationMinutes(entry.startsAt, entry.endsAt),
  };
}

export function projectCalendar(
  { events, entries, tasks, habits, goals, completedEarlier }: CalendarSources,
  { from, until }: Window,
  {
    userId,
    timezone,
    availability,
    firstDate,
    lastDate,
  }: {
    userId: string;
    timezone: string;
    availability: number | null;
    firstDate: string;
    lastDate: string;
  },
) {
  const days = new Map<string, CalendarItem[]>();
  for (const day of daysBetween(from, until)) days.set(day.toISODate()!, []);

  const add = (item: ItemInput) => {
    const start = DateTime.fromISO(item.startsAt, { zone: timezone });
    if (!item.endsAt) {
      const date = start.toISODate()!;
      days.get(date)?.push({ ...item, date, conflict: false, conflictIds: [] });
      return;
    }
    const end = DateTime.fromISO(item.endsAt, { zone: timezone });
    for (const day of daysBetween(
      DateTime.max(from, start.startOf('day')),
      DateTime.min(end, until),
    )) {
      const date = day.toISODate()!;
      days.get(date)?.push({ ...item, date, conflict: false, conflictIds: [] });
    }
  };

  for (const event of events)
    add({
      id: `event:${event.id}`,
      entityId: event.id,
      title: event.title,
      description: event.description,
      type: 'event',
      source: 'EVENT',
      origin: event.origin,
      revision: event.revision,
      startsAt: event.startsAt.toISOString(),
      endsAt: event.endsAt.toISOString(),
      allDay: event.allDay,
      completed: false,
      categoryId: event.categoryId,
      durationMinutes: durationMinutes(event.startsAt, event.endsAt),
    });
  for (const entry of entries) {
    const item = projectEntry(entry, userId, timezone, completedEarlier);
    if (item) add(item);
  }
  for (const habit of habits) {
    for (const item of expandHabit(habit, { from, until })) add(item);
  }
  function addDeadline(
    activity: CalendarSources['goals'][number],
    type: 'task' | 'goal',
    completed: boolean,
    duration: number,
  ) {
    if (!activity.dueAt) return;
    add({
      id: `${type}:${activity.id}`,
      entityId: activity.id,
      title: activity.title,
      description: activity.description,
      type,
      source: 'DEADLINE',
      origin: activity.origin,
      revision: null,
      startsAt: activity.dueAt.toISOString(),
      endsAt: null,
      allDay: false,
      categoryId: activity.categoryId,
      completed,
      durationMinutes: duration,
    });
  }

  for (const task of tasks)
    addDeadline(
      task,
      'task',
      task.status === 'COMPLETED',
      task.estimatedMinutes ?? 0,
    );
  for (const goal of goals)
    addDeadline(goal, 'goal', Boolean(goal.completedAt), 0);

  return {
    from: firstDate,
    to: lastDate,
    timezone,
    days: [...days.entries()].map(([date, items]) =>
      analyzeDay(date, items, availability, timezone),
    ),
  };
}
