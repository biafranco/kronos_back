import type {
  Habit,
  HabitLog,
} from '@prisma/client';

import {
  addDays,
  dateKey,
  startOfWeek,
} from './habit-date.utils.js';

type HabitWithLogs = Habit & {
  logs: HabitLog[];
};

export function isScheduled(
  habit: Habit,
  date: Date,
): boolean {
  return (
    date >= habit.startDate &&
    (!habit.endDate || date <= habit.endDate) &&
    habit.weekdays.includes(date.getUTCDay())
  );
}

export function calculateHabitStats(
  habit: HabitWithLogs,
  today: Date,
) {
  const logs = new Map(
    habit.logs.map((log) => [
      dateKey(log.date),
      log,
    ]),
  );

  let currentStreak = 0;
  let bestStreak = 0;

  const lastDate =
    habit.endDate && habit.endDate < today
      ? habit.endDate
      : today;

  for (
    let day = new Date(habit.startDate);
    day <= lastDate;
    day = addDays(day, 1)
  ) {
    if (!isScheduled(habit, day)) continue;

    const completed = Boolean(
      logs.get(dateKey(day))?.completedAt,
    );

    if (completed) {
      currentStreak++;
      bestStreak = Math.max(
        bestStreak,
        currentStreak,
      );
    } else if (dateKey(day) !== dateKey(today)) {
      currentStreak = 0;
    }
  }

  const monday = startOfWeek(today);

  const history = Array.from(
    { length: 7 },
    (_, index) => {
      const day = addDays(monday, index);
      const key = dateKey(day);
      const log = logs.get(key);

      return {
        date: key,
        scheduled: isScheduled(habit, day),
        completed: Boolean(log?.completedAt),
        amount: log?.amount ?? 0,
        isFuture: day > today,
      };
    },
  );

  const expected = history.filter(
    (day) => day.scheduled && !day.isFuture,
  );

  const completed = expected.filter(
    (day) => day.completed,
  );

  const todayLog = logs.get(dateKey(today));

  const tomorrow = addDays(today, 1);
  const nextStart = habit.startDate > tomorrow ? habit.startDate : tomorrow;
  const nextDate = Array.from({ length: 7 }, (_, offset) => addDays(nextStart, offset))
    .find((day) => isScheduled(habit, day));

  return {
    nextScheduledDate: nextDate ? dateKey(nextDate) : null,
    currentStreak,
    bestStreak,
    scheduledToday: isScheduled(habit, today),
    completedToday: Boolean(todayLog?.completedAt),
    todayAmount: todayLog?.amount ?? 0,
    weeklyExpected: expected.length,
    weeklyCompleted: completed.length,
    consistency: expected.length
      ? Math.round(
          completed.length / expected.length * 100,
        )
      : 0,
    history,
  };
}