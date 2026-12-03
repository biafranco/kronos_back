import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { Origin, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { syncTaskCompletion } from '../shared/utils/task-milestone-sync.js';
import {
  awardExperience,
  revokeExperience,
} from '../gamification/utils/experience.utils.js';import { XP_REWARDS } from '../gamification/gamification.constants.js';

import {
  CreateTaskDto,
  UpdateTaskDto,
} from './dtos/task.dto.js';

import {
  CreateSubtaskDto,
  UpdateSubtaskDto,
} from './dtos/subtask.dto.js';

const taskInclude = {
  category: true,
  subtasks: {
    orderBy: [
      { position: 'asc' },
      { id: 'asc' },
    ],
  },
} satisfies Prisma.TaskInclude;

@Injectable()
export class TasksService {
  constructor(private readonly prisma: PrismaService) {}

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

  private async validateCategory(
    userId: string,
    categoryId?: string | null, db: Prisma.TransactionClient = this.prisma) {
    if (!categoryId) return;

    const category = await db.category.findFirst({
      where: {
        id: categoryId,
        userId,
      },
    });

    if (!category) {
      throw new NotFoundException('Category not found');
    }
  }

  private async getTask(userId: string, id: string, db: Prisma.TransactionClient = this.prisma) {
    const task = await db.task.findFirst({
      where: {
        id,
        userId,
        archivedAt: null,
      },
      include: taskInclude,
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    return task;
  }

  async findAll(keycloakId: string) {
    const userId = await this.getUserId(keycloakId);

    return this.prisma.task.findMany({
      where: {
        userId,
        archivedAt: null,
      },
      include: taskInclude,
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(keycloakId: string, id: string) {
    const userId = await this.getUserId(keycloakId);

    return this.getTask(userId, id);
  }

  async create(
    keycloakId: string,
    dto: CreateTaskDto,
    db: Prisma.TransactionClient = this.prisma,
    origin: Origin = Origin.MANUAL,
  ) {
    const userId = await this.getUserId(keycloakId, db);

    await this.validateCategory(userId, dto.categoryId, db);

    return db.task.create({
      data: {
        ...dto,
        origin,
        userId,
        dueAt: dto.dueAt
          ? new Date(dto.dueAt)
          : null,
      },
      include: taskInclude,
    });
  }

  async update(
    keycloakId: string,
    id: string,
    dto: UpdateTaskDto,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const userId = await this.getUserId(keycloakId, db);

    await this.getTask(userId, id, db);
    await this.validateCategory(userId, dto.categoryId, db);

    return db.task.update({
      where: { id, userId, archivedAt: null },
      data: {
        ...dto,
        dueAt:
          dto.dueAt === undefined
            ? undefined
            : dto.dueAt
              ? new Date(dto.dueAt)
              : null,
      },
      include: taskInclude,
    });
  }

async complete(
  keycloakId: string,
  id: string,
  completed: boolean,
) {
  const userId = await this.getUserId(keycloakId);

  return this.prisma.$transaction(async (tx) => {
    await syncTaskCompletion(
      tx,
      userId,
      id,
      completed,
    );

    return tx.task.findUniqueOrThrow({
      where: {
        id,
        userId,
        archivedAt: null,
      },
      include: taskInclude,
    });
  });
}
  async remove(keycloakId: string, id: string) {
    const userId = await this.getUserId(keycloakId);

    await this.getTask(userId, id);

    await this.prisma.task.update({
      where: { id, userId, archivedAt: null },
      data: {
        archivedAt: new Date(),
      },
    });

    return { success: true };
  }

  async createSubtask(
    keycloakId: string,
    taskId: string,
    dto: CreateSubtaskDto,
    transaction?: Prisma.TransactionClient,
    origin: Origin = Origin.MANUAL,
  ) {
    const db = transaction ?? this.prisma;
    const userId = await this.getUserId(keycloakId, db);

    await this.getTask(userId, taskId, db);

    const create = async (tx: Prisma.TransactionClient) => {
      const last = await tx.subtask.findFirst({
        where: { taskId },
        orderBy: { position: 'desc' },
      });

      return tx.subtask.create({
        data: {
          ...dto,
          origin,
          taskId,
          position: (last?.position ?? -1) + 1,
        },
      });
    };

    return transaction ? create(transaction) : this.prisma.$transaction(create);
  }


  async updateSubtask(
    keycloakId: string,
    taskId: string,
    subtaskId: string,
    dto: UpdateSubtaskDto,
  ) {
    const userId = await this.getUserId(keycloakId);

    await this.getTask(userId, taskId);

    return this.prisma.$transaction(async (tx) => {
      const subtask = await tx.subtask.findFirst({
        where: {
          id: subtaskId,
          taskId,
        },
      });

      if (!subtask) {
        throw new NotFoundException('Subtask not found');
      }

      const { completed, ...data } = dto;

      const updated = await tx.subtask.update({
        where: {
          id: subtaskId,
          taskId,
        },
        data: {
          ...data,
          completedAt:
            completed === undefined
              ? undefined
              : completed
                ? subtask.completedAt ?? new Date()
                : null,
        },
      });

    if (completed === true) {
      await awardExperience(tx, {
        userId,
        sourceKey: `subtask:${subtaskId}`,
        reason: 'SUBTASK_COMPLETED',
        points: XP_REWARDS.SUBTASK,
        occurredAt: updated.completedAt!,
      });
    } else if (completed === false) {
      await revokeExperience(
        tx,
        userId,
        `subtask:${subtaskId}`,
      );
    }

      return updated;
    });
  }

  async removeSubtask(
  keycloakId: string,
  taskId: string,
  subtaskId: string,
  ) {
    const userId = await this.getUserId(keycloakId);

    await this.getTask(userId, taskId);

    const result = await this.prisma.subtask.deleteMany({
      where: {
        id: subtaskId,
        taskId,
      },
    });

    if (!result.count) {
      throw new NotFoundException('Subtask not found');
    }

    return { success: true };
  }
}