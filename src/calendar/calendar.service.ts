import type { Prisma } from '@prisma/client';
import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';

import { DateTime } from 'luxon';

import { PrismaService } from '../prisma/prisma.service.js';

import {
  CalendarQueryDto,
  CreateCalendarEntryDto,
  UpdateCalendarEntryDto,
} from './dtos/calendar.dto.js';

import type {
  CalendarItem,
} from './calendar.types.js';

import { analyzeDay } from './calendar.utils.js';

type ItemInput = Omit<
  CalendarItem,
  'date' | 'conflict' | 'conflictIds'
>;

@Injectable()
export class CalendarService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  private async getUser(keycloakId: string, db: Prisma.TransactionClient = this.prisma) {
    const user = await db.user.findUnique({
      where: { keycloakId },
      include: { preferences: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }

  private validatePeriod(
    startsAt: Date,
    endsAt: Date,
  ) {
    if (
      !Number.isFinite(startsAt.getTime()) ||
      !Number.isFinite(endsAt.getTime()) ||
      endsAt <= startsAt
    ) {
      throw new BadRequestException(
        'Invalid calendar period',
      );
    }
  }

  async findAll(
    keycloakId: string,
    dto: CalendarQueryDto,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const user = await this.getUser(keycloakId, db);
    const timezone = user.timezone;

    const from = DateTime.fromISO(dto.from, {
      zone: timezone,
    }).startOf('day');

    const to = DateTime.fromISO(dto.to, {
      zone: timezone,
    }).startOf('day');

    if (
      !from.isValid ||
      !to.isValid ||
      to.toMillis() < from.toMillis() ||
      to.diff(from, 'days').days > 62
    ) {
      throw new BadRequestException(
        'Invalid date range. Maximum: 63 days',
      );
    }

    const until = to.plus({ days: 1 });

    const startDate = from.toJSDate();
    const endDate = until.toJSDate();

    const [
      events,
      entries,
      tasks,
      habits,
      goals,
    ] = await Promise.all([
      db.event.findMany({
        where: {
          userId: user.id,
          startsAt: { lt: endDate },
          endsAt: { gt: startDate },
        },
      }),

      db.calendarEntry.findMany({
        where: {
          userId: user.id,
          startsAt: { lt: endDate },
          endsAt: { gt: startDate },
        },
        include: {
          task: true,
          habit: {
            include: { logs: true },
          },
          goal: true,
        },
      }),

      db.task.findMany({
        where: {
          userId: user.id,
          archivedAt: null,
          status: { not: 'CANCELLED' },
          dueAt: {
            gte: startDate,
            lt: endDate,
          },
        },
      }),

      db.habit.findMany({
        where: {
          userId: user.id,
          archivedAt: null,
          startDate: {
            lte: new Date(
              `${dto.to}T00:00:00.000Z`,
            ),
          },
          OR: [
            { endDate: null },
            {
              endDate: {
                gte: new Date(
                  `${from.minus({ days: 1 }).toISODate()}T00:00:00.000Z`,
                ),
              },
            },
          ],
        },
        include: {
          schedules: true,
          logs: true,
        },
      }),

      db.goal.findMany({
        where: {
          userId: user.id,
          archivedAt: null,
          dueAt: {
            gte: startDate,
            lt: endDate,
          },
        },
      }),
    ]);

    const days = new Map<
      string,
      CalendarItem[]
    >();

    for (
      let day = from;
      day.toMillis() < until.toMillis();
      day = day.plus({ days: 1 })
    ) {
      days.set(day.toISODate()!, []);
    }

    const addItem = (item: ItemInput) => {
      const start = DateTime.fromISO(
        item.startsAt,
        { zone: timezone },
      );

      const end = item.endsAt
        ? DateTime.fromISO(item.endsAt, {
            zone: timezone,
          })
        : null;

      let day =
        start.toMillis() < from.toMillis()
          ? from
          : start.startOf('day');

      while (day.toMillis() < until.toMillis()) {
        const date = day.toISODate()!;

        if (end) {
          if (day.toMillis() >= end.toMillis()) {
            break;
          }
        } else if (date !== start.toISODate()) {
          break;
        }

        days.get(date)?.push({
          ...item,
          date,
          conflict: false,
          conflictIds: [],
        });

        if (!end) break;

        day = day.plus({ days: 1 });
      }
    };

    const duration = (
      start: Date,
      end: Date,
    ) =>
      Math.round(
        (end.getTime() - start.getTime()) /
          60000,
      );

    // Compromissos.
    for (const event of events) {
      addItem({
        id: `event:${event.id}`,
        entityId: event.id,
        title: event.title,
        description: event.description,
        type: 'event',
        source: 'EVENT',
        startsAt: event.startsAt.toISOString(),
        endsAt: event.endsAt.toISOString(),
        allDay: event.allDay,
        completed: false,
        categoryId: event.categoryId,
        durationMinutes: duration(
          event.startsAt,
          event.endsAt,
        ),
      });
    }

    // Blocos de tempo agendados manualmente.
    for (const entry of entries) {
      const entity =
        entry.task ?? entry.habit ?? entry.goal;

      if (
        !entity ||
        entity.userId !== user.id ||
        entity.archivedAt
      ) {
        continue;
      }

      if (entry.task?.status === 'CANCELLED') {
        continue;
      }

      const type = entry.task
        ? 'task'
        : entry.habit
          ? 'habit'
          : 'goal';

      const date = DateTime.fromJSDate(
        entry.startsAt,
        { zone: timezone },
      ).toISODate();

      const completed = entry.habit
        ? entry.habit.logs.some(
            (log) =>
              log.date.toISOString().slice(0, 10) ===
                date &&
              Boolean(log.completedAt),
          )
        : Boolean(
            entry.task?.completedAt ??
              entry.goal?.completedAt,
          );

      addItem({
        id: `entry:${entry.id}`,
        entityId: entity.id,
        title:
          'title' in entity
            ? entity.title
            : entity.name,
        description: entity.description,
        type,
        source: 'ENTRY',
        startsAt: entry.startsAt.toISOString(),
        endsAt: entry.endsAt.toISOString(),
        allDay: false,
        completed,
        categoryId: entity.categoryId,
        durationMinutes: duration(
          entry.startsAt,
          entry.endsAt,
        ),
      });
    }

    // Prazos das tarefas.
    for (const task of tasks) {
      if (!task.dueAt) continue;

      addItem({
        id: `task:${task.id}`,
        entityId: task.id,
        title: task.title,
        description: task.description,
        type: 'task',
        source: 'DEADLINE',
        startsAt: task.dueAt.toISOString(),
        endsAt: null,
        allDay: false,
        completed: task.status === 'COMPLETED',
        categoryId: task.categoryId,
        durationMinutes:
          task.estimatedMinutes ?? 0,
      });
    }

    // Ocorrências recorrentes dos hábitos.
    for (const habit of habits) {
      const habitStart =
        habit.startDate.toISOString().slice(0, 10);

      const habitEnd =
        habit.endDate?.toISOString().slice(0, 10);

      for (
        let day = from.minus({ days: 1 });
        day.toMillis() < until.toMillis();
        day = day.plus({ days: 1 })
      ) {
        const date = day.toISODate()!;

        if (
          date < habitStart ||
          (habitEnd && date > habitEnd) ||
          !habit.weekdays.includes(
            day.weekday % 7,
          )
        ) {
          continue;
        }

        const completed = habit.logs.some(
          (log) =>
            log.date.toISOString().slice(0, 10) ===
              date &&
            Boolean(log.completedAt),
        );

        if (!habit.schedules.length) {
          addItem({
            id: `habit:${habit.id}:${date}`,
            entityId: habit.id,
            title: habit.name,
            description: habit.description,
            type: 'habit',
            source: 'RECURRENCE',
            startsAt: day.toUTC().toISO()!,
            endsAt: null,
            allDay: true,
            completed,
            categoryId: habit.categoryId,
            durationMinutes: 0,
          });

          continue;
        }

        for (const schedule of habit.schedules) {
          const start = day.set({
            hour: Math.floor(
              schedule.minuteOfDay / 60,
            ),
            minute: schedule.minuteOfDay % 60,
          });

          const end = start.plus({
            minutes: schedule.durationMinutes,
          });

          if (end.toMillis() <= from.toMillis()) {
            continue;
          }

          addItem({
            id: `habit:${habit.id}:${date}:${schedule.id}`,
            entityId: habit.id,
            title: habit.name,
            description: habit.description,
            type: 'habit',
            source: 'RECURRENCE',
            startsAt: start.toUTC().toISO()!,
            endsAt: end.toUTC().toISO()!,
            allDay: false,
            completed,
            categoryId: habit.categoryId,
            durationMinutes:
              schedule.durationMinutes,
          });
        }
      }
    }

    // Prazos das metas.
    for (const goal of goals) {
      if (!goal.dueAt) continue;

      addItem({
        id: `goal:${goal.id}`,
        entityId: goal.id,
        title: goal.title,
        description: goal.description,
        type: 'goal',
        source: 'DEADLINE',
        startsAt: goal.dueAt.toISOString(),
        endsAt: null,
        allDay: false,
        completed: Boolean(goal.completedAt),
        categoryId: goal.categoryId,
        durationMinutes: 0,
      });
    }

    return {
      from: dto.from,
      to: dto.to,
      timezone,
      days: Array.from(days.entries()).map(
        ([date, items]) =>
          analyzeDay(
            date,
            items,
            user.preferences
              ?.dailyWorkloadLimitMinutes ?? null,
            timezone,
          ),
      ),
    };
  }

  async createEntry(
    keycloakId: string,
    dto: CreateCalendarEntryDto,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const user = await this.getUser(keycloakId, db);

    const references = [
      dto.taskId,
      dto.habitId,
      dto.goalId,
    ].filter(Boolean);

    if (references.length !== 1) {
      throw new BadRequestException(
        'Exactly one activity must be selected',
      );
    }

    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(dto.endsAt);

    this.validatePeriod(startsAt, endsAt);

    const entity = dto.taskId
      ? await db.task.findFirst({
          where: {
            id: dto.taskId,
            userId: user.id,
            archivedAt: null,
            status: { not: 'CANCELLED' },
          },
        })
      : dto.habitId
        ? await db.habit.findFirst({
            where: {
              id: dto.habitId,
              userId: user.id,
              archivedAt: null,
            },
          })
        : await db.goal.findFirst({
            where: {
              id: dto.goalId,
              userId: user.id,
              archivedAt: null,
            },
          });

    if (!entity) {
      throw new NotFoundException(
        'Activity not found',
      );
    }

    return db.calendarEntry.create({
      data: {
        ...dto,
        startsAt,
        endsAt,
        userId: user.id,
      },
    });
  }

  async updateEntry(
    keycloakId: string,
    id: string,
    dto: UpdateCalendarEntryDto,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const user = await this.getUser(keycloakId, db);

    const entry =
      await db.calendarEntry.findFirst({
        where: {
          id,
          userId: user.id,
        },
      });

    if (!entry) {
      throw new NotFoundException(
        'Calendar entry not found',
      );
    }

    const startsAt = dto.startsAt
      ? new Date(dto.startsAt)
      : entry.startsAt;

    const endsAt = dto.endsAt
      ? new Date(dto.endsAt)
      : entry.endsAt;

    this.validatePeriod(startsAt, endsAt);

    return db.calendarEntry.update({
      where: {
        id,
        userId: user.id,
      },
      data: {
        startsAt,
        endsAt,
      },
    });
  }

  async removeEntry(
    keycloakId: string,
    id: string,
  ) {
    const user = await this.getUser(keycloakId);

    const result =
      await this.prisma.calendarEntry.deleteMany({
        where: {
          id,
          userId: user.id,
        },
      });

    if (!result.count) {
      throw new NotFoundException(
        'Calendar entry not found',
      );
    }

    return { success: true };
  }
}