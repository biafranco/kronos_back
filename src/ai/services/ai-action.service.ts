import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Origin, Prisma } from '@prisma/client';
import { DateTime } from 'luxon';
import { z } from 'zod';
import type { Activity } from '../explicit-creation.js';
import { CalendarService } from '../../calendar/calendar.service.js';
import { EventsService } from '../../events/events.service.js';
import { GoalsService } from '../../goals/goals.service.js';
import { HabitsService } from '../../habits/habits.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TasksService } from '../../tasks/tasks.service.js';
import { aiActionSchema, type AIAction } from '../schemas/ai-action.schema.js';

const scheduleEvidence = z.object({
  originalPeriod: z.object({
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
  }),
});

type CalendarChange = {
  from: string;
  to: string;
  itemId?: string;
  habitId?: string;
};

@Injectable()
export class AIActionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tasks: TasksService,
    private readonly habits: HabitsService,
    private readonly goals: GoalsService,
    private readonly events: EventsService,
    private readonly calendar: CalendarService,
  ) {}

  async createExplicit(
    tx: Prisma.TransactionClient,
    keycloakId: string,
    user: {
      id: string;
      timezone: string;
      preferences?: { dailyAvailabilityMinutes: number | null } | null;
    },
    activity: Activity,
    origin: Origin,
  ) {
    const changes = await this.execute(
      tx,
      keycloakId,
      user.id,
      user.timezone,
      { type: 'CREATE_ACTIVITY', taskId: null, payload: activity },
      null,
      origin,
    );
    return this.calendarWarnings(
      tx,
      keycloakId,
      changes,
      user.preferences?.dailyAvailabilityMinutes ?? null,
    );
  }

  async resolve(
    keycloakId: string,
    id: string,
    decision: 'ACCEPTED' | 'REJECTED',
    whatsapp?: { accountId: string; conversationId: string },
  ) {
    // A serializable retry covers concurrent decisions and calendar writes.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const user = await tx.user.findUnique({
              where: { keycloakId },
              include: { preferences: true },
            });
            if (!user) throw new NotFoundException('Usuário não encontrado.');

            const suggestion = await tx.aISuggestion.findUnique({
              where: {
                id,
                userId: user.id,
                ...(whatsapp && {
                  message: { conversationId: whatsapp.conversationId },
                }),
              },
              include: {
                message: {
                  select: { conversation: { select: { origin: true } } },
                },
              },
            });
            if (whatsapp) {
              const active = await tx.whatsAppAccount.findFirst({
                where: {
                  id: whatsapp.accountId,
                  userId: user.id,
                  active: true,
                  conversationId: whatsapp.conversationId,
                },
                select: { id: true },
              });
              if (!active)
                throw new NotFoundException(
                  'Vínculo do WhatsApp indisponível.',
                );
            }
            if (!suggestion)
              throw new NotFoundException('Sugestão não encontrada.');
            if (
              suggestion.status === decision ||
              suggestion.status === 'EXPIRED'
            )
              return suggestion;
            if (suggestion.status !== 'PENDING') {
              throw new ConflictException('Esta sugestão já foi decidida.');
            }
            const now = new Date();
            const expired = suggestion.expiresAt && suggestion.expiresAt <= now;
            const status = expired ? 'EXPIRED' : decision;
            let warnings: string[] = [];
            if (status === 'ACCEPTED') {
              if (!user.preferences?.aiEnabled)
                throw new ForbiddenException('O assistente está desativado.');
              const result = aiActionSchema.safeParse({
                type: suggestion.type,
                taskId: suggestion.taskId,
                payload: suggestion.payload,
              });
              if (!result.success) {
                throw new BadRequestException(
                  'A sugestão não contém uma ação válida. Gere uma nova sugestão.',
                );
              }
              const zone = user.timezone;
              const changes = await this.execute(
                tx,
                keycloakId,
                user.id,
                zone,
                result.data,
                suggestion.evidence,
                suggestion.message?.conversation.origin === Origin.WHATSAPP
                  ? Origin.WHATSAPP
                  : Origin.MANUAL,
              );
              warnings = await this.calendarWarnings(
                tx,
                keycloakId,
                changes,
                user.preferences.dailyAvailabilityMinutes,
              );
            }

            return tx.aISuggestion.update({
              where: { id },
              data: {
                status,
                resolvedAt: now,
                ...(warnings.length && {
                  evidence: {
                    ...(suggestion.evidence &&
                    typeof suggestion.evidence === 'object' &&
                    !Array.isArray(suggestion.evidence)
                      ? suggestion.evidence
                      : {}),
                    warnings,
                  },
                }),
              },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (
          !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          error.code !== 'P2034'
        )
          throw error;
        if (attempt >= 2)
          throw new ConflictException(
            'A agenda mudou durante a confirmação. Tente novamente.',
          );
      }
    }
  }

  private async execute(
    tx: Prisma.TransactionClient,
    keycloakId: string,
    userId: string,
    zone: string,
    action: AIAction,
    evidence: Prisma.JsonValue,
    origin: Origin,
  ): Promise<CalendarChange[]> {
    const today = DateTime.now().setZone(zone).startOf('day');

    if (action.type === 'DECOMPOSITION' || action.type === 'PRIORITIZATION') {
      const task = await tx.task.findFirst({
        where: {
          id: action.taskId,
          userId,
          archivedAt: null,
          status: { in: ['PENDING', 'IN_PROGRESS'] },
        },
      });
      if (!task) throw new NotFoundException('Tarefa ativa não encontrada.');
      if (action.type === 'PRIORITIZATION') {
        await this.tasks.update(keycloakId, task.id, action.payload, tx);
      } else {
        for (const subtask of action.payload.subtasks) {
          await this.tasks.createSubtask(
            keycloakId,
            task.id,
            subtask,
            tx,
            origin,
          );
        }
      }
      return [];
    }

    if (action.type === 'CREATE_ACTIVITY') {
      const activity = action.payload;
      switch (activity.kind) {
        case 'task': {
          const { kind: _kind, ...dto } = activity;
          await this.tasks.create(keycloakId, dto, tx, origin);
          return [];
        }
        case 'goal': {
          const { kind: _kind, ...dto } = activity;
          await this.goals.create(keycloakId, dto, tx, origin);
          return [];
        }
        case 'event': {
          const { kind: _kind, ...dto } = activity;
          const range = this.period(dto, zone, true);
          const event = await this.events.create(keycloakId, dto, tx, origin);
          return [{ ...range, itemId: `event:${event.id}` }];
        }
        case 'habit': {
          const { kind: _kind, ...dto } = activity;
          const habit = await this.habits.create(keycloakId, dto, tx, origin);
          if (!habit.schedules.length) return [];
          const start = DateTime.max(
            today,
            DateTime.fromISO(dto.startDate, { zone }),
          );
          const horizon = start.plus({ days: 62 });
          const end = dto.endDate
            ? DateTime.min(
                horizon,
                DateTime.fromISO(dto.endDate, { zone }).plus({ days: 1 }),
              )
            : horizon;
          return end < start
            ? []
            : [
                {
                  from: start.toISODate()!,
                  to: end.toISODate()!,
                  habitId: habit.id,
                },
              ];
        }
      }
    }

    if (action.type === 'RESCHEDULE') {
      const { kind, id, startsAt, endsAt } = action.payload;
      const dto = { startsAt, endsAt };
      const range = this.period(dto, zone);
      if (kind === 'event') {
        const event = await tx.event.findUnique({ where: { id, userId } });
        if (!event) throw new NotFoundException('Evento não encontrado.');
        this.verifyOriginalPeriod(event, evidence);
        await this.events.update(keycloakId, id, dto, tx);
      } else {
        const entry = await tx.calendarEntry.findFirst({
          where: {
            id,
            userId,
            OR: [
              {
                task: {
                  userId,
                  archivedAt: null,
                  status: { in: ['PENDING', 'IN_PROGRESS'] },
                },
              },
              { habit: { userId, archivedAt: null } },
              { goal: { userId, archivedAt: null, completedAt: null } },
            ],
          },
        });
        if (!entry) throw new NotFoundException('Bloco ativo não encontrado.');
        this.verifyOriginalPeriod(entry, evidence);
        await this.calendar.updateEntry(keycloakId, id, dto, tx);
      }
      return [{ ...range, itemId: `${kind}:${id}` }];
    }

    if (action.type === 'DAILY_PLAN' || action.type === 'WEEKLY_PLAN') {
      const blocks = action.payload.blocks.map((dto) => ({
        dto,
        ...this.period(dto, zone),
      }));
      const from = blocks.map((block) => block.from).sort()[0];
      const to = blocks
        .map((block) => block.to)
        .sort()
        .at(-1)!;
      const days = DateTime.fromISO(to, { zone }).diff(
        DateTime.fromISO(from, { zone }),
        'days',
      ).days;
      if (days >= (action.type === 'DAILY_PLAN' ? 1 : 7)) {
        throw new BadRequestException(
          'Os blocos excedem o período do planejamento.',
        );
      }

      const changes: CalendarChange[] = [];
      for (const { dto, ...range } of blocks) {
        if (dto.taskId || dto.goalId) {
          const activity = dto.taskId
            ? await tx.task.findFirst({
                where: {
                  id: dto.taskId,
                  userId,
                  archivedAt: null,
                  status: { in: ['PENDING', 'IN_PROGRESS'] },
                },
              })
            : await tx.goal.findFirst({
                where: {
                  id: dto.goalId,
                  userId,
                  archivedAt: null,
                  completedAt: null,
                },
              });
          if (!activity)
            throw new NotFoundException('Atividade ativa não encontrada.');
        }
        const entry = await this.calendar.createEntry(keycloakId, dto, tx);
        changes.push({ ...range, itemId: `entry:${entry.id}` });
      }
      return changes;
    }
    return [];
  }

  private verifyOriginalPeriod(
    current: { startsAt: Date; endsAt: Date },
    evidence: Prisma.JsonValue,
  ) {
    const original = scheduleEvidence.safeParse(evidence);
    if (
      !original.success ||
      Date.parse(original.data.originalPeriod.startsAt) !==
        current.startsAt.getTime() ||
      Date.parse(original.data.originalPeriod.endsAt) !==
        current.endsAt.getTime()
    ) {
      throw new ConflictException(
        'O horário original mudou ou não está disponível. Gere uma nova sugestão.',
      );
    }
  }

  private period(
    dto: { startsAt: string; endsAt: string },
    zone: string,
    recordEvent = false,
  ) {
    const start = DateTime.fromISO(dto.startsAt, { zone });
    const end = DateTime.fromISO(dto.endsAt, { zone });
    if (
      !start.isValid ||
      !end.isValid ||
      end <= start ||
      (!recordEvent && start < DateTime.now())
    ) {
      throw new BadRequestException(
        'Selecione um período futuro com início anterior ao fim.',
      );
    }
    let lastDay = end.minus({ milliseconds: 1 }).startOf('day');
    if (lastDay.diff(start.startOf('day'), 'days').days > 62) {
      throw new BadRequestException(
        'O período da sugestão deve ter até 63 dias.',
      );
    }
    return { from: start.toISODate()!, to: lastDay.toISODate()! };
  }

  private async calendarWarnings(
    tx: Prisma.TransactionClient,
    keycloakId: string,
    changes: CalendarChange[],
    availability: number | null,
  ) {
    if (!changes.length) return [];
    const from = changes.map((change) => change.from).sort()[0];
    const to = changes
      .map((change) => change.to)
      .sort()
      .at(-1)!;
    const { days } = await this.calendar.findAll(keycloakId, { from, to }, tx);
    const warnings: string[] = [];
    for (const day of days) {
      const affected = day.items.filter((item) =>
        changes.some(
          (change) =>
            item.id === change.itemId ||
            (item.source === 'RECURRENCE' && item.entityId === change.habitId),
        ),
      );
      if (affected.some((item) => item.conflict)) {
        warnings.push(
          `Há sobreposição de horários em ${day.date.split('-').reverse().join('/')}.`,
        );
      }
      if (
        affected.some((item) => item.endsAt && !item.allDay) &&
        (day.overloaded ||
          (availability !== null && day.scheduledMinutes > availability))
      ) {
        warnings.push(
          `A agenda ultrapassa a capacidade diária em ${day.date.split('-').reverse().join('/')}.`,
        );
      }
    }
    return warnings.length > 4
      ? [...warnings.slice(0, 4), 'Veja os demais avisos na agenda.']
      : warnings;
  }
}
