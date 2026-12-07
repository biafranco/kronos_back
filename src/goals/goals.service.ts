import type { ArchivedPageDto } from '../shared/dtos/archived-page.dto.js';
import { agendaOwner, readDeadline } from '../shared/utils/agenda-time.js';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';

import { Origin, type Prisma } from '@prisma/client';
import { syncTaskCompletion } from '../shared/utils/task-milestone-sync.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { awardExperience, revokeExperience } from '../gamification/utils/experience.utils.js';
import { XP_REWARDS } from '../gamification/gamification.constants.js';

import {
  CreateGoalDto,
  UpdateGoalDto,
  CreateMilestoneDto,
  UpdateMilestoneDto,
} from './dtos/goal.dto.js';
import { lockActivityOwner } from '../shared/utils/lock-activity-owner.js';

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
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const goal = await db.goal.findFirst({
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
  db: Prisma.TransactionClient = this.prisma,
) {
  if (!taskId) return null;

  const task = await db.task.findFirst({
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

  async findArchived(keycloakId: string, { q, after, limit = 25 }: ArchivedPageDto) {
    const userId = await this.getUserId(keycloakId);
    const search = q?.trim();
    const where: Prisma.GoalWhereInput = {
      userId,
      archivedAt: { not: null },
      ...(search && { OR: [
        { title: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ] }),
    };
    if (after && !await this.prisma.goal.findFirst({
      where: { ...where, id: after }, select: { id: true },
    })) throw new NotFoundException('Página indisponível.');
    const rows = await this.prisma.goal.findMany({
      where,
      select: { id: true, title: true, description: true, archivedAt: true },
      orderBy: [{ archivedAt: 'desc' }, { id: 'desc' }],
      ...(after && { cursor: { id: after }, skip: 1 }),
      take: limit,
    });
    return rows.map((row) => ({
      id: row.id, title: row.title, description: row.description, archivedAt: row.archivedAt,
    }));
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
    const { id: userId, timezone } = await agendaOwner(db, keycloakId);

    await this.validateCategory(
      userId,
      dto.categoryId,
      db,
    );

    const goal = await db.goal.create({
      data: {
        title: dto.title,
        description: dto.description,
        categoryId: dto.categoryId,
        origin,
        dueAt: dto.dueAt
          ? readDeadline(dto.dueAt, timezone)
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
    const { id: userId, timezone } = await agendaOwner(this.prisma, keycloakId);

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
                ? readDeadline(dueAt, timezone)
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
      await lockActivityOwner(tx, userId);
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

      if (completed === Boolean(goal.completedAt)) return this.withProgress(goal);

      const updated = await tx.goal.update({
        where: { id, userId },
        data: {
          completedAt: completed
            ? goal.completedAt ?? new Date()
            : null,
        },
        include: goalInclude,
      });

      if (updated.completedAt) {
        await awardExperience(tx, {
          userId,
          sourceKey: `goal:${id}`,
          reason: 'GOAL_COMPLETED',
          points: XP_REWARDS.GOAL,
          occurredAt: updated.completedAt,
        });
      } else {
        await revokeExperience(tx, userId, `goal:${id}`);
      }

      return this.withProgress(updated);
    });
  }

  async remove(keycloakId: string, id: string) {
    const userId = await this.getUserId(keycloakId);
    return this.prisma.$transaction(async tx => {
      await lockActivityOwner(tx, userId);
      await this.getGoal(userId, id, tx);
      await tx.goal.update({
        where: { id, userId, archivedAt: null },
        data: { archivedAt: new Date() },
      });
      return { success: true };
    });
  }

  async createMilestone(keycloakId: string, goalId: string, dto: CreateMilestoneDto) {
    const userId = await this.getUserId(keycloakId);
    return this.prisma.$transaction(async (tx) => {
      await lockActivityOwner(tx, userId);
      const goal = await this.getGoal(userId, goalId, tx);
      if (goal.completedAt) {
        throw new BadRequestException('Reopen the goal before adding milestones');
      }

      const task = await this.validateTask(userId, dto.taskId, tx);
      const lastPosition = goal.milestones.reduce(
        (max, milestone) => Math.max(max, milestone.position),
        -1,
      );
      await tx.goalMilestone.create({
        data: {
          title: dto.title,
          taskId: dto.taskId,
          goalId,
          position: lastPosition + 1,
          completedAt: task?.status === 'COMPLETED' ? task.completedAt ?? new Date() : null,
        },
      });

      return this.withProgress(await this.getGoal(userId, goalId, tx));
    });
  }

  async updateMilestone(
    keycloakId: string,
    goalId: string,
    milestoneId: string,
    dto: UpdateMilestoneDto,
  ) {
    const userId = await this.getUserId(keycloakId);
    return this.prisma.$transaction(async (tx) => {
      await lockActivityOwner(tx, userId);
      const goal = await this.getGoal(userId, goalId, tx);
      const milestone = goal.milestones.find((item) => item.id === milestoneId);
      if (!milestone) throw new NotFoundException('Milestone not found');

      const { completed, ...data } = dto;
      const taskId = dto.taskId === undefined ? milestone.taskId : dto.taskId;
      const task = await this.validateTask(userId, taskId, tx);

      let completedAt = milestone.completedAt;
      if (task && task.id !== milestone.taskId) {
        completedAt = task.status === 'COMPLETED' ? task.completedAt ?? new Date() : null;
      }
      if (completed !== undefined) {
        completedAt = completed ? completedAt ?? new Date() : null;
      }

      if (Object.keys(data).length || completedAt?.getTime() !== milestone.completedAt?.getTime()) {
        await tx.goalMilestone.update({
          where: { id: milestoneId, goalId },
          data: { ...data, completedAt },
        });
      }
      if (task && completed !== undefined) {
        await syncTaskCompletion(tx, userId, task.id, completed);
      }
      if (!completedAt && goal.completedAt) {
        await tx.goal.update({
          where: { id: goalId, userId },
          data: { completedAt: null },
        });
      }
      if (!completedAt && (completed === false || goal.completedAt)) {
        await revokeExperience(tx, userId, `goal:${goalId}`);
      }

      return this.withProgress(await this.getGoal(userId, goalId, tx));
    });
  }

  async removeMilestone(
    keycloakId: string,
    goalId: string,
    milestoneId: string,
  ) {
    const userId = await this.getUserId(keycloakId);
    return this.prisma.$transaction(async (tx) => {
      await lockActivityOwner(tx, userId);
      const goal = await this.getGoal(userId, goalId, tx);
      if (goal.completedAt) {
        throw new BadRequestException('Reopen the goal before deleting milestones');
      }

      const result = await tx.goalMilestone.deleteMany({
        where: { id: milestoneId, goalId },
      });
      if (!result.count) {
        throw new NotFoundException('Milestone not found');
      }
      return this.withProgress(await this.getGoal(userId, goalId, tx));
    });
  }
}
