import type { CalendarItem } from './calendar.types.js';
import { analyzeDay, calendarWarnings } from './calendar.utils.js';

function item(
  id: string,
  startsAt: string,
  endsAt: string | null,
  allDay = false,
): CalendarItem {
  return {
    id,
    entityId: id,
    title: id,
    startsAt,
    endsAt,
    allDay,
    type: 'event',
    source: endsAt ? 'EVENT' : 'DEADLINE',
    origin: 'MANUAL',
    revision: 0,
    description: null,
    categoryId: null,
    durationMinutes: 0,
    completed: false,
    date: '2024-11-03',
    conflict: false,
    conflictIds: [],
  };
}

it('clips each timed interval to local boundaries and counts overlapping minutes per item', () => {
  const inputs = [
    item('crossing', '2024-11-03T03:30:00Z', '2024-11-03T04:30:00Z'),
    item('adjacent', '2024-11-03T04:30:00Z', '2024-11-03T05:30:00Z'),
    item('overlap', '2024-11-03T05:00:00Z', '2024-11-03T06:30:00Z'),
    item('all-day', '2024-11-03T04:00:00Z', '2024-11-04T05:00:00Z', true),
    item('deadline', '2024-11-03T04:00:00Z', null),
    item('outside', '2024-11-02T01:00:00Z', '2024-11-02T02:00:00Z'),
  ];
  const day = analyzeDay('2024-11-03', inputs, 180, 'America/New_York');
  expect(day).toMatchObject({
    hasConflicts: true,
    overloaded: false,
    scheduledMinutes: 180,
  });
  const conflicts = Object.fromEntries(
    day.items.map((value) => [value.id, value.conflictIds]),
  );
  expect(conflicts).toEqual({
    crossing: [],
    adjacent: ['overlap'],
    overlap: ['adjacent'],
    'all-day': [],
    deadline: [],
    outside: [],
  });
  expect(
    inputs.every((value) => !value.conflict && !value.conflictIds.length),
  ).toBe(true);
  expect(
    calendarWarnings(
      [day],
      [{ from: day.date, to: day.date, itemId: 'adjacent' }],
      60,
    ),
  ).toHaveLength(2);
  expect(
    calendarWarnings(
      [day],
      [{ from: day.date, to: day.date, itemId: 'all-day' }],
      60,
    ),
  ).toEqual([]);
});
