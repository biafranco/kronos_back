import { endOfCivilDay } from '../shared/utils/agenda-time.js';
import { DateTime } from 'luxon';
import { aiActionSchema, type AIAction } from './schemas/ai-action.schema.js';

export type Activity = Extract<
  AIAction,
  { type: 'CREATE_ACTIVITY' }
>['payload'];
type Result = { activity: Activity } | { clarification: string };
const prefix = 'Para cadastrar, ';
const weekdays = [
  'domingo',
  'segunda',
  'terca',
  'quarta',
  'quinta',
  'sexta',
  'sabado',
];
const weekdayPattern =
  '(?:domingos?|segundas?(?:-feiras?)?|ter[cç]as?(?:-feiras?)?|quartas?(?:-feiras?)?|quintas?(?:-feiras?)?|sextas?(?:-feiras?)?|s[aá]bados?)';
const datePattern = `\\b(?:hoje|amanh[ãa]|ontem|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}/\\d{1,2}(?:/\\d{4})?|${weekdayPattern})(?![\\p{L}\\p{N}_])`;
const timePattern = '\\b(?:[01]?\\d|2[0-3])(?:h(?:[0-5]\\d)?|:[0-5]\\d)\\b';
const hours = {
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  meia: 0.5,
};
const hourWords = '(?:um|uma|dois|duas|tr[eê]s|quatro|cinco|meia)';
const durationPattern = `(?:\\bpor\\s+(\\d{1,4})\\s*(min(?:utos?)?|h(?:oras?)?)|\\b(\\d{1,4})\\s*(min(?:utos?)?|horas?)|\\b(?:por\\s+)?(${hourWords})\\s+horas?)\\b`;
const dateTimeReply = new RegExp(
  `^(?:no dia |na |no |às |das |por )?(?:${datePattern}|${timePattern}|\\d+\\s*(?:minutos?|horas?)\\b|${hourWords}\\s+horas?\\b|diariamente\\b)`,
  'iu',
);
const fold = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const ask = (message: string): Result => ({ clarification: prefix + message });

function command(text: string) {
  // Only a single, affirmative creation request from the user can reach this path.
  if (
    /[\n;"“”]/.test(text) ||
    /\b(?:se|caso|talvez|depois de|em vez de|ignorar|ignore)\b/i.test(text) ||
    /\b(?:e|também)\s+(?:(?:crie|adicione|marque|agende|cadastre|registre|cancele|remova|altere|mova|reagende|organize|planeje|priorize)\b|(?:uma?|outra?)\s+(?:tarefa|hábito|meta|evento|compromisso|consulta)\b)/i.test(
      text,
    )
  )
    return null;

  const clean = text.replace(
    /^(?:por favor[, ]+|(?:você\s+)?pode\s+|quero (?:que você )?)/i,
    '',
  );
  if (
    /(?:^|\s)(?:à agenda|na agenda|ao cronograma|como concluíd[oa]|já existente)\b/i.test(
      clean,
    )
  )
    return null;
  if (
    /^(?:marque|marcar|agende|agendar)\s+(?:(?:uma?|o|a)\s+)?(?:tarefa|meta|h[aá]bito)\b/i.test(
      clean,
    )
  )
    return null;
  return /^(?:(?:crie|criar|adicione|adicionar|cadastre|cadastrar|registre|registrar|marque|marcar|agende|agendar)\s+(?:(?:uma?|o|a)\s+)?(tarefa|h[aá]bito|meta|evento|compromisso|consulta|reuni[aã]o|reserva)\b\s*(?::\s*)?|(?:(tarefa|meta|h[aá]bito|evento|compromisso)\s*:\s*))(.*)$/i.exec(
    clean,
  );
}

function localDate(value: string, today: DateTime) {
  const word = fold(value)
    .replace(/-feiras?$/, '')
    .replace(/s$/, '');
  if (word === 'hoje') return today;
  if (word === 'amanha') return today.plus({ days: 1 });
  if (word === 'ontem') return today.minus({ days: 1 });
  const weekday = weekdays.indexOf(word);
  if (weekday >= 0)
    return today.plus({ days: (weekday - today.weekday + 7) % 7 || 7 });
  const [day, month, year] = word.split('/').map(Number);
  return word.includes('/')
    ? DateTime.fromObject(
        { year: year || today.year, month, day },
        { zone: today.zoneName! },
      )
    : DateTime.fromISO(word, { zone: today.zoneName! });
}

function minuteOfDay(value: string) {
  const [hour, minute = 0] = value.split(/h|:/).map(Number);
  return hour * 60 + minute;
}

export function parseExplicitCreation(
  input: string,
  timezone: string,
  history: { role: string; content: string }[] = [],
  now: DateTime = DateTime.now(),
): Result | null {
  let text = input.trim().replace(/[.!?]+$/, '');
  let match = command(text);
  if (!match && dateTimeReply.test(text)) {
    const replies = [text];
    for (let index = history.length - 1; index >= 1; index -= 2) {
      const question = history[index];
      const prior = history[index - 1];
      if (
        question.role !== 'assistant' ||
        !question.content.startsWith(prefix) ||
        prior.role !== 'user'
      )
        break;
      const previous = prior.content.trim().replace(/[.!?]+$/, '');
      if (command(previous)) {
        text = [previous, ...replies].join(' ');
        match = command(text);
        break;
      }
      if (!dateTimeReply.test(previous)) break;
      replies.unshift(previous);
    }
  }
  if (!match) return null;

  const subject = fold(match[1] ?? match[2]);
  const kind =
    subject === 'tarefa'
      ? 'task'
      : subject === 'meta'
        ? 'goal'
        : subject === 'habito'
          ? 'habit'
          : 'event';
  const isNamedEvent = ['consulta', 'reuniao', 'reserva'].includes(subject);
  const detail = match[3]
    .replace(/^(?:para|de|chamad[oa]|com o título)\s+/i, '')
    .trim();
  const today = now.setZone(timezone).startOf('day');
  if (!today.isValid) return ask('confira o fuso horário nas preferências.');

  const dates = [...detail.matchAll(new RegExp(datePattern, 'giu'))];
  const duration = new RegExp(durationPattern, 'i').exec(detail);
  const times = [...detail.matchAll(new RegExp(timePattern, 'gi'))].filter(
    (time) =>
      !duration ||
      time.index < duration.index ||
      time.index >= duration.index + duration[0].length,
  );
  const minutes = duration?.[5]
    ? hours[fold(duration[5]) as keyof typeof hours] * 60
    : duration
      ? Number(duration[1] ?? duration[3]) *
        (/^h/i.test(duration[2] ?? duration[4]) ? 60 : 1)
      : undefined;
  const daily = /\b(?:diariamente|todos os dias|todo dia|a cada dia)\b/i.exec(
    detail,
  );
  const datesWithExplicitDay = dates.filter(
    (date) => !new RegExp(`^${weekdayPattern}$`, 'i').test(date[0]),
  );
  const scheduleDates = kind === 'habit' ? datesWithExplicitDay : dates;
  const priority =
    kind === 'task'
      ? /\bprioridade\s+(alta|m[eé]dia|baixa)\b/i.exec(detail)
      : null;
  let activity: Activity;

  if (scheduleDates.length > 1 || times.length > (kind === 'event' ? 2 : 1)) {
    return ask('informe uma única data e confirme os horários pretendidos.');
  }
  const date = scheduleDates[0]
    ? localDate(scheduleDates[0][0], today)
    : undefined;
  if (date && !date.isValid)
    return ask('informe uma data válida, por exemplo 15/12/2026.');
  if (minutes !== undefined && (minutes < 1 || minutes > 1440))
    return ask('informe uma duração entre 1 e 1440 minutos.');

  const modifiers = [
    ...scheduleDates,
    ...times,
    ...(kind === 'habit' ? dates : []),
    duration,
    daily,
    priority,
  ].filter(
    (item): item is RegExpExecArray => item !== null && item !== undefined,
  );
  const split = Math.min(detail.length, ...modifiers.map((item) => item.index));
  const name = detail
    .slice(0, split)
    .replace(
      /(?:,|\s+(?:para|por|a partir de|no dia|na|no|em|às|das|com))+\s*$/i,
      '',
    )
    .trim();
  const title = isNamedEvent
    ? [match[1], name].filter(Boolean).join(' ')
    : name;
  if (!title || title.length > 200)
    return ask('informe o nome da atividade (até 200 caracteres).');
  // Preserve only recognized suffixes. Dates or details we cannot interpret require clarification.
  let tail = detail.slice(split);
  for (const item of modifiers.sort((a, b) => b.index - a.index)) {
    const start = item.index - split;
    tail =
      tail.slice(0, start) +
      ' '.repeat(item[0].length) +
      tail.slice(start + item[0].length);
  }
  if (
    tail
      .replace(
        /\b(?:no dia|a partir de|para|por|na|no|em|das|ate|durante|com|e|a)\b|(?:^|\s)(?:às|até|à)(?=\s|$)|[, -]/gi,
        '',
      )
      .trim() ||
    /\b(?:semana que vem|m[eê]s que vem|pela manh[ãa]|à tarde|à noite|fim de semana|dia \d+|meio-dia|meia-noite)\b|\b\d{1,2}h\d+\b|(?:^|\s)às\s+\d/i.test(
      name,
    )
  ) {
    return ask('especifique o título, a data e os horários separadamente.');
  }

  const clock = times[0] ? minuteOfDay(times[0][0]) : undefined;
  const at = (day: DateTime, minute: number) => {
    const time = day.set({
      hour: Math.floor(minute / 60),
      minute: minute % 60,
    });
    return time.hour === Math.floor(minute / 60) &&
      time.getPossibleOffsets().length === 1
      ? time
      : null;
  };
  if (kind === 'event') {
    if (
      !date ||
      clock === undefined ||
      (!times[1] && minutes === undefined) ||
      (times[1] && minutes !== undefined)
    ) {
      return ask(
        'informe a data, o horário de início e o horário de fim ou a duração do compromisso.',
      );
    }
    const start = at(date, clock);
    const end = times[1]
      ? at(date, minuteOfDay(times[1][0]))
      : start?.plus({ minutes });
    if (!start || !end || end <= start)
      return ask(
        'especifique um horário local válido e um fim posterior ao início.',
      );
    activity = { kind, title, startsAt: start.toISO()!, endsAt: end.toISO()! };
  } else if (kind === 'habit') {
    const days = dates
      .filter((value) => new RegExp(`^${weekdayPattern}$`, 'i').test(value[0]))
      .map((value) =>
        weekdays.indexOf(
          fold(value[0])
            .replace(/-feiras?$/, '')
            .replace(/s$/, ''),
        ),
      );
    if ((!daily && !days.length) || (daily && days.length))
      return ask(
        'informe em quais dias o hábito se repete, ou diga “diariamente”.',
      );
    if ((clock === undefined) !== (minutes === undefined))
      return ask(
        'informe o horário e a duração do hábito, ou peça um hábito sem horário.',
      );
    activity = {
      kind,
      name: title,
      weekdays: daily ? [0, 1, 2, 3, 4, 5, 6] : [...new Set(days)],
      startDate: (date ?? today).toISODate()!,
      ...(clock !== undefined &&
        minutes !== undefined && {
          schedules: [{ minuteOfDay: clock, durationMinutes: minutes }],
        }),
    };
  } else {
    if (clock !== undefined && (!date || !at(date, clock)))
      return ask('informe a data e um horário local válido para o prazo.');
    const dueAt = date
      ? (clock === undefined ? endOfCivilDay(date) : at(date, clock))!.toISO()!
      : undefined;
    if (kind === 'goal' && minutes)
      return ask(
        'especifique o prazo da meta. Duração estimada é um campo de tarefa.',
      );
    const rank = priority ? fold(priority[1]) : undefined;
    activity =
      kind === 'task'
        ? {
            kind,
            title,
            dueAt,
            estimatedMinutes: minutes,
            ...(rank && {
              priority:
                rank === 'alta' ? 'HIGH' : rank === 'baixa' ? 'LOW' : 'MEDIUM',
            }),
          }
        : { kind, title, dueAt };
  }
  const parsed = aiActionSchema.safeParse({
    type: 'CREATE_ACTIVITY',
    taskId: null,
    payload: activity,
  });
  return parsed.success && parsed.data.type === 'CREATE_ACTIVITY'
    ? { activity: parsed.data.payload }
    : ask('confira o nome, a data e os horários da atividade.');
}

export function describeCreation(activity: Activity, timezone: string) {
  const format = (value: string) =>
    DateTime.fromISO(value, { zone: timezone }).setLocale('pt-BR');
  const timestamp = (value: string) =>
    format(value).toFormat('dd/MM/yyyy HH:mm');
  if (activity.kind === 'event')
    return `Compromisso cadastrado: ${activity.title}. Início: ${timestamp(activity.startsAt)}. Fim: ${timestamp(activity.endsAt)}.`;
  if (activity.kind === 'habit') {
    const labels = [
      'domingo',
      'segunda',
      'terça',
      'quarta',
      'quinta',
      'sexta',
      'sábado',
    ];
    const schedule = activity.schedules?.[0];
    return `Hábito cadastrado: ${activity.name}. Repetição: ${activity.weekdays.length === 7 ? 'diária' : activity.weekdays.map((day) => labels[day]).join(', ')}. Início: ${format(activity.startDate).toFormat('dd/MM/yyyy')}.${schedule ? ` Horário: ${Math.floor(schedule.minuteOfDay / 60)}:${String(schedule.minuteOfDay % 60).padStart(2, '0')} por ${schedule.durationMinutes} min.` : ''}`;
  }
  return [
    `${activity.kind === 'task' ? 'Tarefa cadastrada' : 'Meta cadastrada'}: ${activity.title}.`,
    activity.dueAt && `Prazo: ${timestamp(activity.dueAt)}.`,
    activity.kind === 'task' &&
      activity.priority &&
      `Prioridade: ${{ HIGH: 'alta', MEDIUM: 'média', LOW: 'baixa' }[activity.priority]}.`,
    activity.kind === 'task' &&
      activity.estimatedMinutes &&
      `Duração estimada: ${activity.estimatedMinutes} min.`,
  ]
    .filter(Boolean)
    .join(' ');
}
