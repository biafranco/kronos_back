import { Settings } from 'luxon';
import { calculateStreak } from './streak.utils.js';

const originalNow = Settings.now;
afterEach(() => {
  Settings.now = originalNow;
});

it('uses civil days, ignores duplicates and preserves a streak while today is still open', () => {
  Settings.now = () => Date.parse('2024-03-11T00:30:00Z');
  const dates = [
    '2024-03-07',
    '2024-03-08',
    '2024-03-08',
    '2024-03-09',
    '2024-03-12',
  ];
  expect(calculateStreak(dates, 'America/New_York')).toEqual({
    currentStreak: 3,
    bestStreak: 3,
    activeToday: false,
    totalActiveDays: 3,
  });
  expect(calculateStreak(dates, 'Europe/Lisbon')).toMatchObject({
    currentStreak: 0,
    bestStreak: 3,
  });
});

it('keeps activity across the DST change on separate civil dates', () => {
  Settings.now = () => Date.parse('2024-03-11T04:15:00Z');
  expect(
    calculateStreak(
      ['2024-03-09', '2024-03-10', '2024-03-11'],
      'America/New_York',
    ),
  ).toMatchObject({ currentStreak: 3, activeToday: true });
});
