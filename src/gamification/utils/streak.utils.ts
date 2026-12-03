import { DateTime } from 'luxon';

export function calculateStreak(
  dates: string[],
  timezone: string,
) {
  const today = DateTime.now()
    .setZone(timezone)
    .startOf('day');

  const uniqueDates = [...new Set(dates)]
    .filter((date) => date <= today.toISODate()!)
    .sort();

  const dateSet = new Set(uniqueDates);

  let currentStreak = 0;
  let bestStreak = 0;
  let sequence = 0;
  let previous: DateTime | null = null;

  for (const date of uniqueDates) {
    const current = DateTime.fromISO(date, {
      zone: timezone,
    });

    if (
      previous &&
      current.toISODate() ===
        previous.plus({ days: 1 }).toISODate()
    ) {
      sequence++;
    } else {
      sequence = 1;
    }

    bestStreak = Math.max(bestStreak, sequence);
    previous = current;
  }

  let cursor = dateSet.has(today.toISODate()!)
    ? today
    : today.minus({ days: 1 });

  while (dateSet.has(cursor.toISODate()!)) {
    currentStreak++;
    cursor = cursor.minus({ days: 1 });
  }

  return {
    currentStreak,
    bestStreak,
    activeToday: dateSet.has(today.toISODate()!),
    totalActiveDays: uniqueDates.length,
  };
}