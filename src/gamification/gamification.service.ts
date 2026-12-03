
import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { DateTime } from 'luxon';
import { PrismaService } from '../prisma/prisma.service.js';

import {
  DAILY_CHALLENGES,
} from './gamification.constants.js';

import {
  awardExperience,
  revokeExperience,
} from './utils/experience.utils.js';import { calculateLevel } from './utils/level.utils.js';
import { calculateStreak } from './utils/streak.utils.js';

const PRODUCTIVE_REASONS = [
  'TASK_COMPLETED',
  'HABIT_COMPLETED',
  'GOAL_COMPLETED',
  'FOCUS_COMPLETED',
];

@Injectable()
export class GamificationService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  private async getUser(keycloakId: string) {
    const user = await this.prisma.user.findUnique({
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

  async getOverview(keycloakId: string) {
    const user = await this.getUser(keycloakId);

    const now = DateTime.now().setZone(user.timezone);
    const today = now.toISODate()!;
    const date = new Date(`${today}T00:00:00.000Z`);

    const dayStart = now.startOf('day').toJSDate();
    const dayEnd = now
      .startOf('day')
      .plus({ days: 1 })
      .toJSDate();

    return this.prisma.$transaction(async (tx) => {
      const [
        logs,
        achievements,
        earnedAchievements,
        activeHabits,
        pendingTasks,
      ] = await Promise.all([
        tx.experienceLog.findMany({
          where: { userId: user.id },
        }),

        tx.achievement.findMany({
          orderBy: { xp: 'asc' },
        }),

        tx.userAchievement.findMany({
          where: { userId: user.id },
        }),

        tx.habit.count({
          where: {
            userId: user.id,
            archivedAt: null,
            startDate: { lte: date },
            OR: [
              { endDate: null },
              { endDate: { gte: date } },
            ],
          },
        }),

        tx.task.count({
          where: {
            userId: user.id,
            archivedAt: null,
            status: {
              in: ['PENDING', 'IN_PROGRESS'],
            },
          },
        }),
      ]);

      const productiveLogs = logs.filter(
        (log) => PRODUCTIVE_REASONS.includes(log.reason),
      );

      const activeDates = productiveLogs.map((log) => {
        if (log.reason === 'HABIT_COMPLETED') {
          return log.sourceKey.split(':').at(-1)!;
        }

        return DateTime.fromJSDate(log.occurredAt)
          .setZone(user.timezone)
          .toISODate()!;
      });

      const streak = calculateStreak(
        activeDates,
        user.timezone,
      );

      const countReason = (reason: string) =>
        logs.filter((log) => log.reason === reason).length;

      const stats = {
        tasksCompleted: countReason('TASK_COMPLETED'),
        subtasksCompleted: countReason('SUBTASK_COMPLETED'),
        habitsCompleted: countReason('HABIT_COMPLETED'),
        goalsCompleted: countReason('GOAL_COMPLETED'),
        milestonesCompleted: countReason('MILESTONE_COMPLETED'),
        focusSessionsCompleted: countReason('FOCUS_COMPLETED'),
        activeHabits,
      };

      const criteria: Record<string, number> = {
        TASKS_COMPLETED: stats.tasksCompleted,
        HABITS_COMPLETED: stats.habitsCompleted,
        GOALS_COMPLETED: stats.goalsCompleted,
        FOCUS_SESSIONS_COMPLETED:
          stats.focusSessionsCompleted,
        ACTIVE_HABITS: activeHabits,
        STREAK: streak.bestStreak,
      };

      const earnedIds = new Set(
        earnedAchievements.map(
          (item) => item.achievementId,
        ),
      );

      // Desbloqueia conquistas elegíveis.
      for (const achievement of achievements) {
        const progress =
          criteria[achievement.criterion] ?? 0;

        if (
          earnedIds.has(achievement.id) ||
          progress < achievement.threshold
        ) {
          continue;
        }

        await tx.userAchievement.createMany({
          data: {
            userId: user.id,
            achievementId: achievement.id,
          },
          skipDuplicates: true,
        });

        await awardExperience(tx, {
          userId: user.id,
          sourceKey: `achievement:${achievement.code}`,
          reason: 'ACHIEVEMENT_UNLOCKED',
          points: achievement.xp,
        });
      }

      // Atividades realizadas no dia atual.
      const todayLogs = logs.filter((log) => {
        if (log.reason === 'HABIT_COMPLETED') {
          return log.sourceKey.endsWith(`:${today}`);
        }

        return (
          log.occurredAt >= dayStart &&
          log.occurredAt < dayEnd
        );
      });

      const dailyCriteria: Record<string, number> = {
        TASKS_COMPLETED: todayLogs.filter(
          (log) => log.reason === 'TASK_COMPLETED',
        ).length,

        HABITS_COMPLETED: todayLogs.filter(
          (log) => log.reason === 'HABIT_COMPLETED',
        ).length,

        FOCUS_SESSIONS_COMPLETED: todayLogs.filter(
          (log) => log.reason === 'FOCUS_COMPLETED',
        ).length,

        ACTIVITY_XP: todayLogs
          .filter(
            (log) =>
              log.reason !== 'ACHIEVEMENT_UNLOCKED' &&
              log.reason !== 'DAILY_CHALLENGE_COMPLETED',
          )
          .reduce((sum, log) => sum + log.points, 0),
      };

      const scheduledHabits = await tx.habit.count({
        where: {
          userId: user.id,
          archivedAt: null,
          startDate: { lte: date },
          weekdays: {
            has: now.weekday % 7,
          },
          OR: [
            { endDate: null },
            { endDate: { gte: date } },
          ],
        },
      });

      // Seleciona desafios compatíveis com a rotina.
      const availableChallenges = DAILY_CHALLENGES.filter(
        (challenge) => {
          if (challenge.criterion === 'TASKS_COMPLETED') {
            return (
              pendingTasks +
              dailyCriteria.TASKS_COMPLETED >=
              challenge.threshold
            );
          }

          if (challenge.criterion === 'HABITS_COMPLETED') {
            return scheduledHabits >= challenge.threshold;
          }

          return true;
        },
      );

      const selectedChallenge =
        availableChallenges[
          Math.floor(now.toSeconds() / 86400) %
            availableChallenges.length
        ] ?? DAILY_CHALLENGES[3];

      let challenge = await tx.dailyChallenge.upsert({
        where: {
          userId_date: {
            userId: user.id,
            date,
          },
        },
        update: {},
        create: {
          ...selectedChallenge,
          userId: user.id,
          date,
        },
      });

      const challengeProgress =
        dailyCriteria[challenge.criterion] ?? 0;

const challengeCompleted =
  challengeProgress >= challenge.threshold;

if (challengeCompleted) {
  if (!challenge.completedAt) {
    challenge = await tx.dailyChallenge.update({
      where: { id: challenge.id },
      data: {
        completedAt: new Date(),
      },
    });
  }

        await awardExperience(tx, {
            userId: user.id,
            sourceKey: `challenge:${today}`,
            reason: 'DAILY_CHALLENGE_COMPLETED',
            points: challenge.xp,
            occurredAt: challenge.completedAt!,
        });
        } else {
        if (challenge.completedAt) {
            challenge = await tx.dailyChallenge.update({
            where: { id: challenge.id },
            data: {
                completedAt: null,
            },
            });
        }

        await revokeExperience(
            tx,
            user.id,
            `challenge:${today}`,
        );
        }

      // Recarrega os dados após conceder recompensas.
      const [
        experience,
        unlockedAchievements,
        recentExperience,
      ] = await Promise.all([
        tx.experienceLog.aggregate({
          where: { userId: user.id },
          _sum: { points: true },
        }),

        tx.userAchievement.findMany({
          where: { userId: user.id },
        }),

        tx.experienceLog.findMany({
          where: { userId: user.id },
          orderBy: { occurredAt: 'desc' },
          take: 20,
        }),
      ]);

      const unlockedMap = new Map(
        unlockedAchievements.map((item) => [
          item.achievementId,
          item.earnedAt,
        ]),
      );

      const totalXp = experience._sum.points ?? 0;

      return {
        ...calculateLevel(totalXp),

        streak,

        stats,

        achievements: achievements.map((achievement) => {
          const earnedAt =
            unlockedMap.get(achievement.id) ?? null;

          return {
            ...achievement,
            unlocked: earnedAt !== null,
            earnedAt,
            progress: Math.min(
              criteria[achievement.criterion] ?? 0,
              achievement.threshold,
            ),
          };
        }),

        unlockedAchievements:
          unlockedAchievements.length,

        totalAchievements: achievements.length,

        dailyChallenge: {
          ...challenge,
          progress: Math.min(
            challengeProgress,
            challenge.threshold,
          ),
          completed: challenge.completedAt !== null,
        },

        recentExperience,
      };
    }, {
      timeout: 20000,
    });
  }

  async getExperienceHistory(keycloakId: string) {
    const user = await this.getUser(keycloakId);

    return this.prisma.experienceLog.findMany({
      where: {
        userId: user.id,
      },
      orderBy: {
        occurredAt: 'desc',
      },
      take: 100,
    });
  }
}
