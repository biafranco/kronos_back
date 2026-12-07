import { BadRequestException } from '@nestjs/common';
import {
  agendaWindow,
  civilDaysForInterval,
  readDeadline,
  readInstant,
} from './agenda-time.js';

const zone = 'America/New_York';

describe('agenda temporal contracts', () => {
  it.each([
    ['2024-03-10', 23],
    ['2024-11-03', 25],
    ['2024-02-29', 24],
  ])('keeps local day %s as %s elapsed hours', (date, hours) => {
    const { from, until } = agendaWindow(date, date, zone);
    expect(until.diff(from, 'hours').hours).toBe(hours);
    expect(readDeadline(date, zone).getTime()).toBe(until.toMillis() - 1);
  });

  it('finishes a day with a midnight DST jump at the next local midnight', () => {
    const { from, until } = agendaWindow(
      '2018-11-04',
      '2018-11-04',
      'America/Sao_Paulo',
    );
    expect(from.hour).toBe(1);
    expect(until.hour).toBe(0);
    expect(until.diff(from, 'hours').hours).toBe(23);
  });

  it('clips an exclusive end at local midnight into the previous civil date', () => {
    expect(
      civilDaysForInterval(
        readInstant('2024-12-31T23:00:00-05:00'),
        readInstant('2025-01-01T00:00:00-05:00'),
        zone,
      ),
    ).toEqual({ from: '2024-12-31', to: '2024-12-31' });
  });

  it.each(['2023-02-29', '2024-01-01T00:00:00', '2024-01-01T00:00:00-25:00'])(
    'rejects invalid or ambiguous deadline %s',
    (input) => {
      expect(() => readDeadline(input, zone)).toThrow(BadRequestException);
    },
  );
});
