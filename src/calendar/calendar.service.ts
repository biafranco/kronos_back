import { DateTime } from 'luxon';
import { Origin, type Prisma } from '@prisma/client';
import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  agendaOwner,
  agendaWindow,
  civilDaysForInterval,
  assertRevision,
  readInstant,
  rethrowAgendaWrite,
  revisionConflict,
  validateInterval,
} from '../shared/utils/agenda-time.js';
import { lockActivityOwner } from '../shared/utils/lock-activity-owner.js';
import type {
  CalendarQueryDto,
  CreateCalendarEntryDto,
  UpdateCalendarEntryDto,
} from './dtos/calendar.dto.js';
import { calendarWarnings, type CalendarChange } from './calendar.utils.js';
import { projectCalendar } from './calendar-projection.js';
import { readCalendarSources } from './calendar-sources.js';

@Injectable()
export class CalendarService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(
    keycloakId: string,
    dto: CalendarQueryDto,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const user = await agendaOwner(db, keycloakId);
    const window = agendaWindow(dto.from, dto.to, user.timezone);
    const sources = await readCalendarSources(
      db,
      user.id,
      window.from,
      window.until,
      dto.to,
    );
    return projectCalendar(sources, window, {
      userId: user.id,
      timezone: user.timezone,
      firstDate: dto.from,
      lastDate: dto.to,
      availability: user.preferences?.dailyWorkloadLimitMinutes ?? null,
    });
  }

  async warnings(
    keycloakId: string,
    changes: CalendarChange[],
    db: Prisma.TransactionClient,
    availability: number | null = null,
  ): Promise<string[]> {
    if (!changes.length) return [];
    const from = changes.reduce(
      (earliest, change) => (change.from < earliest ? change.from : earliest),
      changes[0].from,
    );
    const to = changes.reduce(
      (latest, change) => (change.to > latest ? change.to : latest),
      changes[0].to,
    );
    const limit = DateTime.fromISO(from, { zone: 'utc' })
      .plus({ days: 62 })
      .toISODate()!;
    const { days } = await this.findAll(
      keycloakId,
      { from, to: to > limit ? limit : to },
      db,
    );
    return calendarWarnings(days, changes, availability);
  }

  async warningsForItem(
    keycloakId: string,
    item: { id: string; startsAt: Date; endsAt: Date },
    kind: 'entry' | 'event',
    timezone: string,
    db: Prisma.TransactionClient,
    availability: number | null,
  ) {
    const period = civilDaysForInterval(item.startsAt, item.endsAt, timezone);
    return this.warnings(
      keycloakId,
      [{ ...period, itemId: `${kind}:${item.id}` }],
      db,
      availability,
    );
  }

  async createEntry(
    keycloakId: string,
    dto: CreateCalendarEntryDto,
    transaction?: Prisma.TransactionClient,
    origin: Origin = Origin.MANUAL,
  ) {
    const startsAt = readInstant(dto.startsAt);
    const endsAt = readInstant(dto.endsAt);
    validateInterval(startsAt, endsAt);
    const save = async (db: Prisma.TransactionClient) => {
      const user = await agendaOwner(db, keycloakId);
      await lockActivityOwner(db, user.id);
      const reference = {
        taskId: dto.taskId ?? null,
        habitId: dto.habitId ?? null,
        goalId: dto.goalId ?? null,
      };
      await this.validateActivity(
        db,
        user.id,
        reference,
        origin !== Origin.MANUAL,
      );
      const data = { ...reference, startsAt, endsAt, userId: user.id };
      const existing = await db.calendarEntry.findFirst({
        where: data,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const item =
        existing ??
        (await db.calendarEntry.create({ data: { ...data, origin } }));
      return transaction
        ? { ...item, warnings: [] }
        : {
            ...item,
            warnings: await this.warningsForItem(
              keycloakId,
              item,
              'entry',
              user.timezone,
              db,
              user.preferences?.dailyAvailabilityMinutes ?? null,
            ),
          };
    };
    return transaction ? save(transaction) : this.prisma.$transaction(save);
  }

  async updateEntry(
    keycloakId: string,
    id: string,
    dto: UpdateCalendarEntryDto,
    transaction?: Prisma.TransactionClient,
    activeOnly = false,
  ) {
    const save = async (db: Prisma.TransactionClient) => {
      const user = await agendaOwner(db, keycloakId);
      await lockActivityOwner(db, user.id);
      const current = await db.calendarEntry.findUnique({
        where: { id, userId: user.id },
      });
      if (!current) throw new NotFoundException('Bloco não encontrado.');
      if (!transaction && dto.revision === undefined)
        throw new BadRequestException('Informe a revisão do item.');
      assertRevision(current.revision, dto.revision);
      await this.validateActivity(db, user.id, current, activeOnly);
      const startsAt =
        dto.startsAt === undefined
          ? current.startsAt
          : readInstant(dto.startsAt);
      const endsAt =
        dto.endsAt === undefined ? current.endsAt : readInstant(dto.endsAt);
      validateInterval(startsAt, endsAt);
      const item = await db.calendarEntry
        .update({
          where: { id, userId: user.id, revision: current.revision },
          data: { startsAt, endsAt, revision: { increment: 1 } },
        })
        .catch(rethrowAgendaWrite);
      return transaction
        ? { ...item, warnings: [] }
        : {
            ...item,
            warnings: await this.warningsForItem(
              keycloakId,
              item,
              'entry',
              user.timezone,
              db,
              user.preferences?.dailyAvailabilityMinutes ?? null,
            ),
          };
    };
    return transaction ? save(transaction) : this.prisma.$transaction(save);
  }

  private async validateActivity(
    db: Prisma.TransactionClient,
    userId: string,
    {
      taskId,
      habitId,
      goalId,
    }: { taskId: string | null; habitId: string | null; goalId: string | null },
    activeOnly: boolean,
  ) {
    if ([taskId, habitId, goalId].filter(Boolean).length !== 1) {
      throw new BadRequestException('Selecione exatamente uma atividade.');
    }
    const owned = { userId, archivedAt: null };
    const activity = taskId
      ? await db.task.findFirst({
          where: {
            ...owned,
            id: taskId,
            status: activeOnly
              ? { in: ['PENDING', 'IN_PROGRESS'] }
              : { not: 'CANCELLED' },
          },
          select: { id: true },
        })
      : habitId
        ? await db.habit.findFirst({
            where: { ...owned, id: habitId },
            select: { id: true },
          })
        : await db.goal.findFirst({
            where: {
              ...owned,
              id: goalId!,
              ...(activeOnly && { completedAt: null }),
            },
            select: { id: true },
          });
    if (!activity) throw new NotFoundException('Atividade indisponível.');
  }

  async removeEntry(keycloakId: string, id: string, revision?: number) {
    const user = await agendaOwner(this.prisma, keycloakId);
    const { count } = await this.prisma.calendarEntry.deleteMany({
      where: { id, userId: user.id, revision },
    });
    if (count) return { success: true };
    if (
      revision !== undefined &&
      (await this.prisma.calendarEntry.count({
        where: { id, userId: user.id },
      }))
    ) {
      throw revisionConflict();
    }
    throw new NotFoundException('Bloco não encontrado.');
  }
}
