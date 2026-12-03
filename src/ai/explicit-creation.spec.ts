import { DateTime } from 'luxon';
import { parseExplicitCreation } from './explicit-creation.js';

const timezone = 'America/Sao_Paulo';
// After midnight UTC, but still December 1 in the user's timezone.
const now = DateTime.fromISO('2026-12-02T01:00:00Z');
const parse = (input: string) =>
  parseExplicitCreation(input, timezone, [], now);

describe('Explicit creation commands', () => {
  it.each([
    [
      'Crie uma tarefa para estudar amanhã.',
      {
        kind: 'task',
        title: 'estudar',
        dueAt: '2026-12-02T23:59:59.999-03:00',
      },
    ],
    ['Meta: entregar o TCC', { kind: 'goal', title: 'entregar o TCC' }],
    [
      'Adicione o hábito de beber água diariamente.',
      {
        kind: 'habit',
        name: 'beber água',
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        startDate: '2026-12-01',
      },
    ],
    [
      'Marque uma consulta com o dentista amanhã das 14h às 15h.',
      {
        kind: 'event',
        title: 'consulta com o dentista',
        startsAt: '2026-12-02T14:00:00.000-03:00',
        endsAt: '2026-12-02T15:00:00.000-03:00',
      },
    ],
    [
      'Cadastre uma tarefa para revisar amanhã por 30 minutos',
      { kind: 'task', title: 'revisar', estimatedMinutes: 30 },
    ],
  ])('validates the explicit activity in %s', (input, activity) => {
    expect(parse(input)).toMatchObject({ activity });
  });

  it.each([
    'Marque uma consulta com o dentista às 14h.',
    'Marque uma consulta amanhã às 14h.',
    'Marque uma reunião em 31/02/2026 das 14h às 15h.',
    'Adicione um hábito de caminhada.',
    'Crie uma tarefa para revisar amanhã às 25h.',
  ])(
    'asks without creating when details are missing or invalid in %s',
    (input) => {
      expect(parse(input)).toHaveProperty('clarification');
    },
  );

  it.each([
    'Sugira uma tarefa para hoje.',
    'Não crie uma tarefa para revisar.',
    'Organize minha agenda e proponha atividades.',
    'Marque uma tarefa como concluída.',
    'Crie uma tarefa se achar necessário.',
    'Reagende a consulta amanhã.',
    'Crie uma tarefa de revisão e uma meta de leitura.',
  ])('never grants automatic creation for %s', (input) => {
    expect(parse(input)).toBeNull();
  });

  it('uses the previous explicit instruction when the user supplies the missing event details', () => {
    const content = 'Marque uma consulta com o dentista às 14h.';
    const result = parse(content);
    expect(result).toHaveProperty('clarification');
    if (!result || !('clarification' in result)) return;
    expect(
      parseExplicitCreation(
        'Amanhã, por 1 hora',
        timezone,
        [
          { role: 'user', content },
          { role: 'assistant', content: result.clarification },
        ],
        now,
      ),
    ).toMatchObject({
      activity: {
        kind: 'event',
        startsAt: '2026-12-02T14:00:00.000-03:00',
        endsAt: '2026-12-02T15:00:00.000-03:00',
      },
    });
  });

  it('recognizes scheduled habits with plural weekdays', () => {
    expect(
      parse(
        'Adicione um hábito de leitura às segundas e quartas às 14h por 30 minutos',
      ),
    ).toMatchObject({
      activity: {
        kind: 'habit',
        name: 'leitura',
        weekdays: [1, 3],
        schedules: [{ minuteOfDay: 840, durationMinutes: 30 }],
      },
    });
  });

  it('keeps the explicit intent through two clarification replies', () => {
    const original = 'Marque uma consulta com o dentista às 14h.';
    const question =
      'Para cadastrar, informe a data e a duração do compromisso.';
    expect(
      parseExplicitCreation(
        'Por uma hora',
        timezone,
        [
          { role: 'user', content: original },
          { role: 'assistant', content: question },
          { role: 'user', content: 'Amanhã' },
          { role: 'assistant', content: question },
        ],
        now,
      ),
    ).toMatchObject({
      activity: {
        kind: 'event',
        endsAt: '2026-12-02T15:00:00.000-03:00',
      },
    });
  });

  it('asks for a different time during a local daylight-saving gap', () => {
    expect(
      parseExplicitCreation(
        'Crie um evento chamado teste em 08/03/2026 das 02h às 04h',
        'America/New_York',
        [],
        DateTime.fromISO('2026-03-01T00:00:00Z'),
      ),
    ).toHaveProperty('clarification');
  });
});
