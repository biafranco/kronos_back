import {
  Injectable,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service.js';

@Injectable()
export class AIContextService {
  constructor(private readonly prisma: PrismaService) {}

  async getUser(keycloakId: string) {
    const user = await this.prisma.user.findUnique({
      where: { keycloakId },
      select: {
        id: true,
        timezone: true,
        preferences: true,
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }

  async getEnabledUser(keycloakId: string) {
    const user = await this.getUser(keycloakId);

    if (!user.preferences?.aiEnabled) {
      throw new ForbiddenException('AI is disabled in user preferences');
    }

    return user;
  }

  async buildContext(keycloakId: string) {
    const user = await this.getEnabledUser(keycloakId);

    const now = new Date();

    const until = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

    const [tasks, habits, goals, events, calendarEntries] = await Promise.all([
      this.prisma.task.findMany({
        where: {
          userId: user.id,
          archivedAt: null,
          status: {
            in: ['PENDING', 'IN_PROGRESS'],
          },
        },
        select: {
          id: true,
          title: true,
          priority: true,
          status: true,
          dueAt: true,
          estimatedMinutes: true,
          subtasks: {
            select: {
              title: true,
              completedAt: true,
              estimatedMinutes: true,
            },
            orderBy: { position: 'asc' },
            take: 20,
          },
        },
        orderBy: { dueAt: 'asc' },
        take: 60,
      }),

      this.prisma.habit.findMany({
        where: {
          userId: user.id,
          archivedAt: null,
        },
        select: {
          id: true,
          name: true,
          weekdays: true,
          startDate: true,
          endDate: true,
          targetAmount: true,
          unit: true,
          schedules: {
            select: {
              minuteOfDay: true,
              durationMinutes: true,
            },
          },
        },
        take: 30,
      }),

      this.prisma.goal.findMany({
        where: {
          userId: user.id,
          archivedAt: null,
          completedAt: null,
        },
        select: {
          id: true,
          title: true,
          dueAt: true,
          milestones: {
            select: {
              title: true,
              completedAt: true,
              taskId: true,
            },
            orderBy: { position: 'asc' },
            take: 20,
          },
        },
        take: 30,
      }),

      this.prisma.event.findMany({
        where: {
          userId: user.id,
          startsAt: { lte: until },
          endsAt: { gte: now },
        },
        select: {
          id: true,
          title: true,
          startsAt: true,
          endsAt: true,
          allDay: true,
        },
        orderBy: { startsAt: 'asc' },
        take: 100,
      }),

      this.prisma.calendarEntry.findMany({
        where: {
          userId: user.id,
          startsAt: { lte: until },
          endsAt: { gte: now },
        },
        select: {
          id: true,
          startsAt: true,
          endsAt: true,
          taskId: true,
          habitId: true,
          goalId: true,
        },
        orderBy: { startsAt: 'asc' },
        take: 100,
      }),
    ]);

    return {
      userId: user.id,
      data: {
        currentDate: now.toISOString(),
        timezone: user.timezone,
        preferences: {
          mainObjective: user.preferences?.mainObjective,
          challenges: user.preferences?.challenges,
          organizationStyle: user.preferences?.organizationStyle,
          dailyAvailabilityMinutes: user.preferences?.dailyAvailabilityMinutes,
          dailyWorkloadLimitMinutes:
            user.preferences?.dailyWorkloadLimitMinutes,
        },
        tasks,
        habits,
        goals,
        events,
        calendarEntries,
      },
    };
  }
}
