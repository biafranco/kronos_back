import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import {
  awardExperience,
  revokeExperience,
} from '../../gamification/utils/experience.utils.js';

import { XP_REWARDS } from '../../gamification/gamification.constants.js';

export async function syncTaskCompletion(
  tx: Prisma.TransactionClient,
  userId: string,
  taskId: string,
  completed: boolean,
) {
  const task = await tx.task.findFirst({
    where: {
      id: taskId,
      userId,
      archivedAt: null,
    },
  });

  if (!task) {
    throw new NotFoundException('Task not found');
  }

  const completedAt = completed
    ? task.completedAt ?? new Date()
    : null;

  const status = completed ? 'COMPLETED' : 'PENDING';
  if (task.status !== status || task.completedAt?.getTime() !== completedAt?.getTime()) {
    await tx.task.update({
      where: { id: taskId, userId, archivedAt: null },
      data: { status, completedAt },
    });
  }

  await tx.goalMilestone.updateMany({
    where: {
      taskId,
      goal: { userId, archivedAt: null },
      ...(completedAt
        ? { OR: [{ completedAt: null }, { completedAt: { not: completedAt } }] }
        : { completedAt: { not: null } }),
    },
    data: { completedAt },
  });

  if (completedAt) {
    await awardExperience(tx, {
      userId,
      sourceKey: `task:${taskId}`,
      reason: 'TASK_COMPLETED',
      points: XP_REWARDS.TASK[task.priority],
      occurredAt: completedAt,
    });

    return;
  }

  await revokeExperience(
    tx,
    userId,
    `task:${taskId}`,
  );

  const affectedGoals = await tx.goal.findMany({
    where: {
      userId,
      archivedAt: null,
      completedAt: { not: null },
      milestones: {
        some: {
          taskId,
          completedAt: null,
        },
      },
    },
    select: {
      id: true,
    },
  });

  if (affectedGoals.length > 0) {
    await tx.goal.updateMany({
      where: {
        userId,
        id: {
          in: affectedGoals.map((goal) => goal.id),
        },
      },
      data: {
        completedAt: null,
      },
    });

    await tx.experienceLog.deleteMany({
      where: {
        userId,
        sourceKey: {
          in: affectedGoals.map(
            (goal) => `goal:${goal.id}`,
          ),
        },
      },
    });
  }
}