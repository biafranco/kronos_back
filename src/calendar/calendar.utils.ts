import { DateTime } from 'luxon';

import type {
  CalendarItem,
  CalendarDay,
} from './calendar.types.js';

export function analyzeDay(
  date: string,
  items: CalendarItem[],
  availabilityMinutes: number | null,
  timezone: string,
): CalendarDay {
  const dayStart = DateTime.fromISO(date, {
    zone: timezone,
  }).toMillis();

  const dayEnd = DateTime.fromISO(date, {
    zone: timezone,
  }).plus({ days: 1 }).toMillis();

  const intervals = items
    .filter(
      (item) =>
        !item.allDay &&
        item.endsAt !== null &&
        item.source !== 'DEADLINE',
    )
    .map((item) => ({
      item,
      start: Math.max(
        dayStart,
        Date.parse(item.startsAt),
      ),
      end: Math.min(
        dayEnd,
        Date.parse(item.endsAt!),
      ),
    }))
    .filter((interval) => interval.end > interval.start)
    .sort((a, b) => a.start - b.start);

  for (let i = 0; i < intervals.length; i++) {
    for (
      let j = i + 1;
      j < intervals.length;
      j++
    ) {
      const a = intervals[i];
      const b = intervals[j];

      if (b.start >= a.end) break;

      if (
        a.start < b.end &&
        b.start < a.end
      ) {
        a.item.conflict = true;
        b.item.conflict = true;

        a.item.conflictIds.push(b.item.id);
        b.item.conflictIds.push(a.item.id);
      }
    }
  }

  const scheduledMinutes = Math.round(
    intervals.reduce(
      (total, interval) =>
        total +
        (interval.end - interval.start) / 60000,
      0,
    ),
  );

  return {
    date,
    items: items.sort(
      (a, b) =>
        Number(b.allDay) - Number(a.allDay) ||
        Date.parse(a.startsAt) -
          Date.parse(b.startsAt),
    ),
    scheduledMinutes,
    availabilityMinutes,
    overloaded:
      availabilityMinutes !== null &&
      scheduledMinutes > availabilityMinutes,
    hasConflicts: items.some(
      (item) => item.conflict,
    ),
  };
}