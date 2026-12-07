import { DateTime } from 'luxon';

import type { CalendarItem, CalendarDay } from './calendar.types.js';

export function analyzeDay(
  date: string,
  sourceItems: readonly CalendarItem[],
  availabilityMinutes: number | null,
  timezone: string,
): CalendarDay {
  const items = sourceItems.map((item): CalendarItem => ({
    ...item,
    conflict: false,
    conflictIds: [],
  }));
  const dayStart = DateTime.fromISO(date, {
    zone: timezone,
  }).toMillis();

  const dayEnd = DateTime.fromISO(date, {
    zone: timezone,
  })
    .plus({ days: 1 })
    .startOf('day')
    .toMillis();

  const intervals = items
    .filter(
      (item) =>
        !item.allDay && item.endsAt !== null && item.source !== 'DEADLINE',
    )
    .map((item) => ({
      item,
      start: Math.max(dayStart, Date.parse(item.startsAt)),
      end: Math.min(dayEnd, Date.parse(item.endsAt!)),
    }))
    .filter((interval) => interval.end > interval.start)
    .sort((a, b) => a.start - b.start || a.item.id.localeCompare(b.item.id));

  for (let i = 0; i < intervals.length; i++) {
    for (let j = i + 1; j < intervals.length; j++) {
      const a = intervals[i];
      const b = intervals[j];

      if (b.start >= a.end) break;

      a.item.conflict = true;
      b.item.conflict = true;
      a.item.conflictIds.push(b.item.id);
      b.item.conflictIds.push(a.item.id);
    }
  }

  const scheduledMinutes = Math.round(
    intervals.reduce(
      (total, interval) => total + (interval.end - interval.start) / 60000,
      0,
    ),
  );

  return {
    date,
    items: items.sort(
      (a, b) =>
        Number(b.allDay) - Number(a.allDay) ||
        Date.parse(a.startsAt) - Date.parse(b.startsAt) ||
        a.id.localeCompare(b.id),
    ),
    scheduledMinutes,
    availabilityMinutes,
    overloaded:
      availabilityMinutes !== null && scheduledMinutes > availabilityMinutes,
    hasConflicts: items.some((item) => item.conflict),
  };
}
export type CalendarChange = {
  from: string;
  to: string;
  itemId?: string;
  habitId?: string;
};

export function calendarWarnings(
  days: CalendarDay[],
  changes: CalendarChange[],
  availability: number | null,
) {
  const warnings: string[] = [];
  for (const day of days) {
    const affected = day.items.filter((item) =>
      changes.some(
        (change) =>
          item.id === change.itemId ||
          (item.source === 'RECURRENCE' && item.entityId === change.habitId),
      ),
    );
    const date = day.date.split('-').reverse().join('/');
    if (affected.some((item) => item.conflict))
      warnings.push(`Há sobreposição de horários em ${date}.`);
    if (
      affected.some((item) => item.endsAt && !item.allDay) &&
      (day.overloaded ||
        (availability !== null && day.scheduledMinutes > availability))
    ) {
      warnings.push(`A agenda ultrapassa a capacidade diária em ${date}.`);
    }
  }
  return warnings.length > 4
    ? [...warnings.slice(0, 4), 'Veja os demais avisos na agenda.']
    : warnings;
}
