import type { TaskHistoryDto } from './dtos/task-history.dto.js';
import { agendaOwner, readDeadline } from '../shared/utils/agenda-time.js';
import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { Origin, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { lockActivityOwner } from '../shared/utils/lock-activity-owner.js';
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

  async findAll(keycloakId: string, { history, q, after, limit = 25 }: TaskHistoryDto = {}) {
    const userId = await this.getUserId(keycloakId);

    const where: Prisma.TaskWhereInput = {
      userId,
      archivedAt: history === 'archived' ? { not: null } : null,
      ...(history === 'completed' && { status: 'COMPLETED' }),
      ...(history && q?.trim() && { OR: [
        { title: { contains: q.trim(), mode: 'insensitive' } },
        { description: { contains: q.trim(), mode: 'insensitive' } },
      ] }),
    };
    if (history && after && !await this.prisma.task.findFirst({
      where: { ...where, id: after }, select: { id: true },
    })) throw new NotFoundException('Página indisponível.');
    return this.prisma.task.findMany({
      where,
      include: taskInclude,
      orderBy: [
        history === 'completed' ? { completedAt: 'desc' }
          : history === 'archived' ? { archivedAt: 'desc' } : { createdAt: 'desc' },
        { id: 'desc' },
      ],
      ...(history && { take: limit, ...(after && { cursor: { id: after }, skip: 1 }) }),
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
    const { id: userId, timezone } = await agendaOwner(db, keycloakId);

    await this.validateCategory(userId, dto.categoryId, db);

    return db.task.create({
      data: {
        title: dto.title,
        description: dto.description,
        priority: dto.priority,
        estimatedMinutes: dto.estimatedMinutes,
        categoryId: dto.categoryId,
        origin,
        userId,
        dueAt: dto.dueAt
          ? readDeadline(dto.dueAt, timezone)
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
    const { id: userId, timezone } = await agendaOwner(db, keycloakId);

    await this.getTask(userId, id, db);
    await this.validateCategory(userId, dto.categoryId, db);

    return db.task.update({
      where: { id, userId, archivedAt: null },
      data: {
        title: dto.title,
        description: dto.description,
        priority: dto.priority,
        estimatedMinutes: dto.estimatedMinutes,
        categoryId: dto.categoryId,
        dueAt:
          dto.dueAt === undefined
            ? undefined
            : dto.dueAt
              ? readDeadline(dto.dueAt, timezone)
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
    await lockActivityOwner(tx, userId);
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
    return this.prisma.$transaction(async tx => {
      await lockActivityOwner(tx, userId);
      await this.getTask(userId, id, tx);
      await tx.task.update({
        where: { id, userId, archivedAt: null },
        data: { archivedAt: new Date() },
      });
      return { success: true };
    });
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
          title: dto.title,
          estimatedMinutes: dto.estimatedMinutes,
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

    return this.prisma.$transaction(async (tx) => {
      await lockActivityOwner(tx, userId);
      await this.getTask(userId, taskId, tx);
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
      if (completed !== undefined && !Object.keys(data).length && completed === Boolean(subtask.completedAt)) {
        return subtask;
      }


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

  async removeSubtask(keycloakId: string, taskId: string, subtaskId: string) {
    const userId = await this.getUserId(keycloakId);
    return this.prisma.$transaction(async tx => {
      await lockActivityOwner(tx, userId);
      await this.getTask(userId, taskId, tx);
      const result = await tx.subtask.deleteMany({ where: { id: subtaskId, taskId } });
      if (!result.count) throw new NotFoundException('Subtask not found');
      return { success: true };
    });
  }
}
