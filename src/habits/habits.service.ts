import type { ArchivedPageDto } from '../shared/dtos/archived-page.dto.js';
import { lockActivityOwner } from '../shared/utils/lock-activity-owner.js';
import { Origin, type Prisma } from '@prisma/client';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import {
  awardExperience,
  revokeExperience,
} from '../gamification/utils/experience.utils.js';import { XP_REWARDS } from '../gamification/gamification.constants.js';
import { PrismaService } from '../prisma/prisma.service.js';

import {
  CreateHabitDto,
  UpdateHabitDto,
  UpsertHabitLogDto,
} from './dtos/habit.dto.js';

import {
  parseDate,
  todayInTimezone,
} from './habit-date.utils.js';

import {
  calculateHabitStats,
  isScheduled,
} from './habit-stats.utils.js';

const habitInclude = {
  category: true,
  logs: true,
  schedules: {
    orderBy: {
      minuteOfDay: 'asc' as const,
    },
  },
};

@Injectable()
export class HabitsService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  private async getUser(keycloakId: string, db: Prisma.TransactionClient = this.prisma) {
    const user = await db.user.findUnique({
      where: { keycloakId },
      select: {
        id: true,
        timezone: true,
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }

  private async getHabit(
    userId: string,
    id: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const habit = await db.habit.findFirst({
      where: {
        id,
        userId,
        archivedAt: null,
      },
      include: habitInclude,
    });

    if (!habit) {
      throw new NotFoundException('Habit not found');
    }

    return habit;
  }

  private async validateCategory(
    userId: string,
    categoryId?: string | null, db: Prisma.TransactionClient = this.prisma) {
    if (!categoryId) return;

    const category =
      await db.category.findFirst({
        where: {
          id: categoryId,
          userId,
        },
      });

    if (!category) {
      throw new NotFoundException('Category not found');
    }
  }

  private validateSchedules(
    schedules?: {
      minuteOfDay: number;
      durationMinutes: number;
    }[],
  ) {
    if (!schedules) return;

    const minutes = schedules.map(
      (schedule) => schedule.minuteOfDay,
    );

    if (new Set(minutes).size !== minutes.length) {
      throw new BadRequestException(
        'Duplicate habit schedules',
      );
    }
  }

  async findAll(keycloakId: string) {
    const user = await this.getUser(keycloakId);
    const today = todayInTimezone(user.timezone);

    const habits = await this.prisma.habit.findMany({
      where: {
        userId: user.id,
        archivedAt: null,
      },
      include: habitInclude,
      orderBy: { createdAt: 'desc' },
    });

    return habits.map((habit) => ({
      ...habit,
      stats: calculateHabitStats(habit, today),
    }));
  }

  async findArchived(keycloakId: string, { q, after, limit = 25 }: ArchivedPageDto) {
    const userId = (await this.getUser(keycloakId)).id;
    const search = q?.trim();
    const where: Prisma.HabitWhereInput = {
      userId,
      archivedAt: { not: null },
      ...(search && { OR: [
        { name: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ] }),
    };
    if (after && !await this.prisma.habit.findFirst({
      where: { ...where, id: after }, select: { id: true },
    })) throw new NotFoundException('Página indisponível.');
    const rows = await this.prisma.habit.findMany({
      where,
      select: { id: true, name: true, description: true, archivedAt: true },
      orderBy: [{ archivedAt: 'desc' }, { id: 'desc' }],
      ...(after && { cursor: { id: after }, skip: 1 }),
      take: limit,
    });
    return rows.map((row) => ({
      id: row.id, title: row.name, description: row.description, archivedAt: row.archivedAt,
    }));
  }

  async findOne(
    keycloakId: string,
    id: string,
  ) {
    const user = await this.getUser(keycloakId);
    const habit = await this.getHabit(user.id, id);

    return {
      ...habit,
      stats: calculateHabitStats(
        habit,
        todayInTimezone(user.timezone),
      ),
    };
  }

  async create(
    keycloakId: string,
    dto: CreateHabitDto,
    db: Prisma.TransactionClient = this.prisma,
    origin: Origin = Origin.MANUAL,
  ) {
    const user = await this.getUser(keycloakId, db);

    await this.validateCategory(
      user.id,
      dto.categoryId,
      db,
    );

    this.validateSchedules(dto.schedules);

    const startDate = parseDate(dto.startDate);

    const endDate = dto.endDate
      ? parseDate(dto.endDate)
      : null;

    if (endDate && endDate < startDate) {
      throw new BadRequestException(
        'End date precedes start date',
      );
    }

    const { schedules, ...data } = dto;

    const habit = await db.habit.create({
      data: {
        ...data,
        origin,
        startDate,
        endDate,
        userId: user.id,
        schedules: {
          create: schedules ?? [],
        },
      },
      include: habitInclude,
    });

    return {
      ...habit,
      stats: calculateHabitStats(
        habit,
        todayInTimezone(user.timezone),
      ),
    };
  }

  async update(
    keycloakId: string,
    id: string,
    dto: UpdateHabitDto,
  ) {
    const user = await this.getUser(keycloakId);
    const habit = await this.getHabit(user.id, id);

    await this.validateCategory(
      user.id,
      dto.categoryId,
    );

    this.validateSchedules(dto.schedules);

    const startDate = dto.startDate
      ? parseDate(dto.startDate)
      : habit.startDate;

    const endDate =
      dto.endDate === undefined
        ? habit.endDate
        : dto.endDate
          ? parseDate(dto.endDate)
          : null;

    if (endDate && endDate < startDate) {
      throw new BadRequestException(
        'End date precedes start date',
      );
    }

    const { schedules, ...data } = dto;

    const updated = await this.prisma.habit.update({
      where: {
        id,
        userId: user.id,
      },
      data: {
        ...data,
        startDate,
        endDate,
        ...(schedules !== undefined
          ? {
              schedules: {
                deleteMany: {},
                create: schedules,
              },
            }
          : {}),
      },
      include: habitInclude,
    });

    return {
      ...updated,
      stats: calculateHabitStats(
        updated,
        todayInTimezone(user.timezone),
      ),
    };
  }


  async upsertLog(
    keycloakId: string,
    id: string,
    date: string,
    dto: UpsertHabitLogDto,
  ) {
    const user = await this.getUser(keycloakId);
    const logDate = parseDate(date);
    const today = todayInTimezone(user.timezone);

    if (logDate > today) {
      throw new BadRequestException(
        'Cannot register future habits',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await lockActivityOwner(tx, user.id);
      const habit = await this.getHabit(user.id, id, tx);
      if (!isScheduled(habit, logDate)) {
        throw new BadRequestException('Habit is not scheduled for this date');
      }
      const existing = await tx.habitLog.findUnique({
        where: {
          habitId_date: {
            habitId: id,
            date: logDate,
          },
        },
      });

      if (existing?.amount === dto.amount && Boolean(existing.completedAt) === (dto.amount >= habit.targetAmount)) {
        return;
      }

      const completedAt =
        dto.amount >= habit.targetAmount
          ? existing?.completedAt ?? new Date()
          : null;

      await tx.habitLog.upsert({
        where: {
          habitId_date: {
            habitId: id,
            date: logDate,
          },
        },
        create: {
          habitId: id,
          date: logDate,
          amount: dto.amount,
          completedAt,
        },
        update: {
          amount: dto.amount,
          completedAt,
        },
      });

      const sourceKey =
        `habit:${id}:${logDate.toISOString().slice(0, 10)}`;

      if (completedAt) {
        await awardExperience(tx, {
          userId: user.id,
          sourceKey,
          reason: 'HABIT_COMPLETED',
          points: XP_REWARDS.HABIT,
          occurredAt: completedAt,
        });
      } else {
        await revokeExperience(
          tx,
          user.id,
          sourceKey,
        );
      }
    });

    return this.findOne(keycloakId, id);
  }

  async remove(keycloakId: string, id: string) {
    const { id: userId } = await this.getUser(keycloakId);
    return this.prisma.$transaction(async tx => {
      await lockActivityOwner(tx, userId);
      await this.getHabit(userId, id, tx);
      await tx.habit.update({
        where: { id, userId, archivedAt: null },
        data: { archivedAt: new Date() },
      });
      return { success: true };
    });
  }

}