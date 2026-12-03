import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';

import { Origin, type Prisma, type PrismaClient } from '@prisma/client';
import { syncTaskCompletion } from '../shared/utils/task-milestone-sync.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { awardExperience } from '../gamification/utils/experience.utils.js';
import { XP_REWARDS } from '../gamification/gamification.constants.js';

import {
  CreateGoalDto,
  UpdateGoalDto,
  CreateMilestoneDto,
  UpdateMilestoneDto,
} from './dtos/goal.dto.js';
import { DefaultArgs } from '@prisma/client/runtime/library';

const goalInclude = {
  category: true,
  milestones: {
    include: {
      task: true,
    },
    orderBy: [
      { position: 'asc' },
      { id: 'asc' },
    ],
  },
} satisfies Prisma.GoalInclude;

type GoalWithMilestones = Prisma.GoalGetPayload<{
  include: typeof goalInclude;
}>;

@Injectable()
export class GoalsService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  private async getUserId(keycloakId: string, db: Prisma.TransactionClient = this.prisma) {
    const user = await db.user.findUnique({
      where: { keycloakId },
      select: { id: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user.id;
  }

  private async getGoal(
    userId: string,
    id: string,
  ) {
    const goal = await this.prisma.goal.findFirst({
      where: {
        id,
        userId,
        archivedAt: null,
      },
      include: goalInclude,
    });

    if (!goal) {
      throw new NotFoundException('Goal not found');
    }

    return goal;
  }

  private withProgress(goal: GoalWithMilestones) {
    const totalMilestones = goal.milestones.length;

    const completedMilestones =
      goal.milestones.filter(
        (milestone) => milestone.completedAt,
      ).length;

    return {
      ...goal,
      totalMilestones,
      completedMilestones,
      progress: goal.completedAt
        ? 100
        : totalMilestones
          ? Math.round(
              completedMilestones /
              totalMilestones * 100,
            )
          : 0,
    };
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

private async validateTask(
  userId: string,
  taskId?: string | null,
) {
  if (!taskId) return null;

  const task = await this.prisma.task.findFirst({
    where: {
      id: taskId,
      userId,
      archivedAt: null,
    },
  });

  if (!task) {
    throw new NotFoundException('Task not found');
  }

  return task;
}
  async findAll(keycloakId: string) {
    const userId = await this.getUserId(keycloakId);

    const goals = await this.prisma.goal.findMany({
      where: {
        userId,
        archivedAt: null,
      },
      include: goalInclude,
      orderBy: { createdAt: 'desc' },
    });

    return goals.map(
      (goal) => this.withProgress(goal),
    );
  }

  async findOne(
    keycloakId: string,
    id: string,
  ) {
    const userId = await this.getUserId(keycloakId);

    return this.withProgress(
      await this.getGoal(userId, id),
    );
  }

  async create(
    keycloakId: string,
    dto: CreateGoalDto,
    db: Prisma.TransactionClient = this.prisma,
    origin: Origin = Origin.MANUAL,
  ) {
    const userId = await this.getUserId(keycloakId, db);

    await this.validateCategory(
      userId,
      dto.categoryId,
      db,
    );

    const goal = await db.goal.create({
      data: {
        ...dto,
        origin,
        dueAt: dto.dueAt
          ? new Date(dto.dueAt)
          : null,
        userId,
      },
      include: goalInclude,
    });

    return this.withProgress(goal);
  }

  async update(
    keycloakId: string,
    id: string,
    dto: UpdateGoalDto,
  ) {
    const userId = await this.getUserId(keycloakId);

    await this.getGoal(userId, id);

    await this.validateCategory(
      userId,
      dto.categoryId,
    );

    const { dueAt, ...data } = dto;

    const goal = await this.prisma.goal.update({
      where: { id, userId },
      data: {
        ...data,
        ...(dueAt !== undefined
          ? {
              dueAt: dueAt
                ? new Date(dueAt)
                : null,
            }
          : {}),
      },
      include: goalInclude,
    });

    return this.withProgress(goal);
  }

  async complete(
    keycloakId: string,
    id: string,
    completed: boolean,
  ) {
    const userId = await this.getUserId(keycloakId);

    return this.prisma.$transaction(async (tx) => {
      const goal = await tx.goal.findFirst({
        where: {
          id,
          userId,
          archivedAt: null,
        },
        include: goalInclude,
      });

      if (!goal) {
        throw new NotFoundException('Goal not found');
      }

      if (
        completed &&
        goal.milestones.some(
          (milestone) => !milestone.completedAt,
        )
      ) {
        throw new BadRequestException(
          'Complete all milestones first',
        );
      }

      const updated = await tx.goal.update({
        where: { id, userId },
        data: {
          completedAt: completed
            ? goal.completedAt ?? new Date()
            : null,
        },
        include: goalInclude,
      });

      if (completed) {
        await awardExperience(tx, {
          userId,
          sourceKey: `goal:${id}`,
          reason: 'GOAL_COMPLETED',
          points: XP_REWARDS.GOAL,
          occurredAt: updated.completedAt!,
        });
      }

      return this.withProgress(updated);
    });
  }

  async remove(
    keycloakId: string,
    id: string,
  ) {
    const userId = await this.getUserId(keycloakId);

    await this.getGoal(userId, id);

    await this.prisma.goal.update({
      where: { id, userId },
      data: {
        archivedAt: new Date(),
      },
    });

    return { success: true };
  }

async createMilestone(
  keycloakId: string,
  goalId: string,
  dto: CreateMilestoneDto,
) {
  const userId = await this.getUserId(keycloakId);
  const goal = await this.getGoal(userId, goalId);

  if (goal.completedAt) {
    throw new BadRequestException(
      'Reopen the goal before adding milestones',
    );
  }

  const task = await this.validateTask(
    userId,
    dto.taskId,
  );

  const lastPosition = goal.milestones.reduce(
    (max, milestone) =>
      Math.max(max, milestone.position),
    -1,
  );

  await this.prisma.goalMilestone.create({
    data: {
      ...dto,
      goalId,
      position: lastPosition + 1,
      completedAt:
        task?.status === 'COMPLETED'
          ? task.completedAt ?? new Date()
          : null,
    },
  });

  return this.findOne(keycloakId, goalId);
}

async updateMilestone(
  keycloakId: string,
  goalId: string,
  milestoneId: string,
  dto: UpdateMilestoneDto,
) {
  const userId = await this.getUserId(keycloakId);

  return this.prisma.$transaction(async (tx) => {
    const goal = await tx.goal.findFirst({
      where: {
        id: goalId,
        userId,
        archivedAt: null,
      },
      include: goalInclude,
    });

    if (!goal) {
      throw new NotFoundException('Goal not found');
    }

    const milestone = goal.milestones.find(
      (item) => item.id === milestoneId,
    );

    if (!milestone) {
      throw new NotFoundException(
        'Milestone not found',
      );
    }

    const { completed, ...data } = dto;

    const taskId =
      dto.taskId !== undefined
        ? dto.taskId
        : milestone.taskId;

    const task = taskId
      ? await tx.task.findFirst({
          where: {
            id: taskId,
            userId,
            archivedAt: null,
          },
        })
      : null;

    if (taskId && !task) {
      throw new NotFoundException('Task not found');
    }

    let completedAt = milestone.completedAt;

    // Se uma nova tarefa foi vinculada,
    // herda o status dela.
    if (
      dto.taskId !== undefined &&
      dto.taskId !== milestone.taskId &&
      task
    ) {
      completedAt =
        task.status === 'COMPLETED'
          ? task.completedAt ?? new Date()
          : null;
    }

    // Se houve uma alteração explícita de conclusão.
    if (completed !== undefined) {
      completedAt = completed
        ? completedAt ?? new Date()
        : null;
    }

    await tx.goalMilestone.update({
      where: {
        id: milestoneId,
        goalId,
      },
      data: {
        ...data,
        completedAt,
      },
    });

    // Sincroniza a tarefa e suas outras etapas.
    if (taskId && completed !== undefined) {
      await syncTaskCompletion(
        tx,
        userId,
        taskId,
        completed,
      );
    }

    // Reabre a meta se a etapa ficou pendente.
    if (completed === true) {
      await awardExperience(tx, {
        userId,
        sourceKey: `goal:${goalId}`,
        reason: 'GOAL_COMPLETED',
        points: XP_REWARDS.GOAL,
        occurredAt: new Date(),
      });
    } else if (completed === false) {
      await revokeExperience(
        tx,
        userId,
        `goal:${goalId}`,
      );
    }

    if (!completedAt && goal.completedAt) {
      await tx.goal.update({
        where: {
          id: goalId,
          userId,
        },
        data: {
          completedAt: null,
        },
      });
    }

    const updatedGoal =
      await tx.goal.findUniqueOrThrow({
        where: {
          id: goalId,
          userId,
        },
        include: goalInclude,
      });

    return this.withProgress(updatedGoal);
  });
}

  async removeMilestone(
    keycloakId: string,
    goalId: string,
    milestoneId: string,
  ) {
    const userId = await this.getUserId(keycloakId);
    const goal = await this.getGoal(userId, goalId);

    if (goal.completedAt) {
      throw new BadRequestException(
        'Reopen the goal before deleting milestones',
      );
    }

    const result =
      await this.prisma.goalMilestone.deleteMany({
        where: {
          id: milestoneId,
          goalId,
        },
      });

    if (!result.count) {
      throw new NotFoundException(
        'Milestone not found',
      );
    }

    return this.findOne(keycloakId, goalId);
  }
}

function revokeExperience(tx: Omit<PrismaClient<Prisma.PrismaClientOptions, never, DefaultArgs>, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">, userId: string, arg2: string) {
  throw new Error('Function not implemented.');
}
