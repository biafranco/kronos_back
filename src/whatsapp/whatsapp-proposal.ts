import type { AISuggestion } from '@prisma/client';
import { aiActionSchema } from '../ai/schemas/ai-action.schema.js';
import type { Reply } from './whatsapp-meta.service.js';

export function proposalReply(
  suggestion: AISuggestion,
  timezone: string,
): Reply {
  const parsed = aiActionSchema.safeParse({
    type: suggestion.type,
    taskId: suggestion.taskId,
    payload: suggestion.payload,
  });
  if (!parsed.success)
    return { text: 'Peça uma nova proposta para revisar os detalhes da ação.' };
  const action = parsed.data;
  const evidence = suggestion.evidence;
  const labels =
    evidence &&
    typeof evidence === 'object' &&
    !Array.isArray(evidence) &&
    Array.isArray(evidence.labels)
      ? evidence.labels.filter(
          (label): label is string => typeof label === 'string',
        )
      : [];
  const format = (value: string) =>
    new Intl.DateTimeFormat('pt-BR', {
      timeZone: timezone,
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(value));
  const period = (value: { startsAt: string; endsAt: string }) =>
    `${format(value.startsAt)} até ${format(value.endsAt)}`;
  const lines: (string | undefined | null | false)[] = [];
  const priorities = { LOW: 'Baixa', MEDIUM: 'Média', HIGH: 'Alta' };

  switch (action.type) {
    case 'CREATE_ACTIVITY': {
      const value = action.payload;
      if (value.kind === 'habit') {
        const days = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
        lines.push(
          `Criar hábito: ${value.name}`,
          value.description,
          `Dias: ${value.weekdays.map((day) => days[day]).join(', ')}`,
          `Início: ${value.startDate}`,
          value.endDate && `Fim: ${value.endDate}`,
          `Quantidade por dia: ${value.targetAmount ?? 1} ${value.unit ?? ''}`,
          ...(value.schedules ?? []).map((schedule) => {
            const hours = String(
              Math.floor(schedule.minuteOfDay / 60),
            ).padStart(2, '0');
            const minutes = String(schedule.minuteOfDay % 60).padStart(2, '0');
            return `${hours}:${minutes} por ${schedule.durationMinutes} min`;
          }),
        );
      } else if (value.kind === 'event') {
        lines.push(
          `Criar evento: ${value.title}`,
          period(value),
          value.description,
          value.allDay && 'Dia inteiro',
          value.location && `Local: ${value.location}`,
        );
      } else {
        lines.push(
          `Criar ${value.kind === 'task' ? 'tarefa' : 'meta'}: ${value.title}`,
          value.description,
          value.dueAt &&
            `Prazo: ${value.dueAt.length === 10 ? value.dueAt : format(value.dueAt)}`,
        );
        if (value.kind === 'task') {
          lines.push(
            `Prioridade: ${priorities[value.priority ?? 'MEDIUM']}`,
            value.estimatedMinutes
              ? `Duração: ${value.estimatedMinutes} min`
              : undefined,
          );
        }
      }
      break;
    }
    case 'DECOMPOSITION':
      if (!labels[0]) return { text: suggestion.reason };
      lines.push(
        `Dividir tarefa: ${labels[0]}`,
        ...action.payload.subtasks.map(
          (step) =>
            `• ${step.title}${step.estimatedMinutes ? ` (${step.estimatedMinutes} min)` : ''}`,
        ),
      );
      break;
    case 'PRIORITIZATION':
      if (!labels[0]) return { text: suggestion.reason };
      lines.push(
        `Alterar prioridade de ${labels[0]} para ${priorities[action.payload.priority]}.`,
      );
      break;
    case 'RESCHEDULE':
      if (!labels[0]) return { text: suggestion.reason };
      lines.push(`Reagendar: ${labels[0]}`, period(action.payload));
      break;
    case 'DAILY_PLAN':
    case 'WEEKLY_PLAN':
      if (labels.length !== action.payload.blocks.length)
        return { text: suggestion.reason };
      lines.push(
        action.type === 'DAILY_PLAN' ? 'Plano diário' : 'Plano semanal',
        ...action.payload.blocks.map(
          (block, index) => `• ${labels[index]}: ${period(block)}`,
        ),
      );
      break;
    default:
      lines.push(suggestion.title, suggestion.reason);
  }
  const text = lines.filter(Boolean).join('\n');
  return text.length <= 1024
    ? { text, suggestionId: suggestion.id }
    : {
        text: 'A proposta é longa para os botões do WhatsApp. Peça uma ação menor ou revise a proposta pelo painel do aplicativo.',
      };
}
