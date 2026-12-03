import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { awardExperience } from '../gamification/utils/experience.utils.js';
import { XP_REWARDS } from '../gamification/gamification.constants.js';
import type { FocusSession } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service.js';
import { CreateFocusSessionDto } from './dtos/create-focus-session.dto.js';

@Injectable()
export class FocusService {
  constructor(private readonly prisma: PrismaService) {}

  private async getUserId(keycloakId: string) {
    const user = await this.prisma.user.findUnique({
      where: { keycloakId },
      select: { id: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user.id;
  }

  private async getSession(userId: string, id: string) {
    const session = await this.prisma.focusSession.findFirst({
      where: { id, userId },
    });

    if (!session) {
      throw new NotFoundException('Focus session not found');
    }

    return session;
  }

  private getElapsed(session: FocusSession, now = new Date()) {
    const additional =
      session.status === 'RUNNING' && session.lastResumedAt
        ? Math.max(
            0,
            Math.floor(
              (now.getTime() -
                session.lastResumedAt.getTime()) / 1000,
            ),
          )
        : 0;

    return Math.min(
      session.plannedSeconds,
      session.elapsedSeconds + additional,
    );
  }

  async findAll(keycloakId: string) {
    const userId = await this.getUserId(keycloakId);

    return this.prisma.focusSession.findMany({
      where: { userId },
      include: {
        task: true,
        subtask: true,
        pauses: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findActive(keycloakId: string) {
    const userId = await this.getUserId(keycloakId);

    const session = await this.prisma.focusSession.findFirst({
      where: {
        userId,
        status: { in: ['RUNNING', 'PAUSED'] },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (
      session?.status === 'RUNNING' &&
      this.getElapsed(session) >= session.plannedSeconds
    ) {
      await this.complete(keycloakId, session.id);
      return null;
    }

    return session;
  }

  async create(
    keycloakId: string,
    dto: CreateFocusSessionDto,
  ) {
    const userId = await this.getUserId(keycloakId);

    const active = await this.findActive(keycloakId);

    if (active) {
      throw new ConflictException(
        'There is already an active focus session',
      );
    }

    if (dto.taskId) {
      const task = await this.prisma.task.findFirst({
        where: {
          id: dto.taskId,
          userId,
          archivedAt: null,
        },
      });

      if (!task) {
        throw new NotFoundException('Task not found');
      }
    }

    if (dto.subtaskId) {
      if (!dto.taskId) {
        throw new BadRequestException(
          'Subtask requires a task',
        );
      }

      const subtask = await this.prisma.subtask.findFirst({
        where: {
          id: dto.subtaskId,
          taskId: dto.taskId,
          task: {
            userId,
            archivedAt: null,
          },
        },
      });

      if (!subtask) {
        throw new NotFoundException('Subtask not found');
      }
    }

    return this.prisma.focusSession.create({
      data: {
        ...dto,
        userId,
        status: 'PAUSED',
      },
    });
  }

  async resume(keycloakId: string, id: string) {
    const userId = await this.getUserId(keycloakId);
    const session = await this.getSession(userId, id);

    if (session.status === 'RUNNING') return session;

    if (session.status !== 'PAUSED') {
      throw new BadRequestException(
        'Session cannot be resumed',
      );
    }

    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      await tx.focusPause.updateMany({
        where: {
          sessionId: id,
          endedAt: null,
        },
        data: { endedAt: now },
      });

      return tx.focusSession.update({
        where: { id, userId, status: 'PAUSED' },
        data: {
          status: 'RUNNING',
          startedAt: session.startedAt ?? now,
          lastResumedAt: now,
        },
      });
    });
  }

  async pause(keycloakId: string, id: string) {
    const userId = await this.getUserId(keycloakId);
    const session = await this.getSession(userId, id);

    if (session.status === 'PAUSED') return session;

    if (session.status !== 'RUNNING') {
      throw new BadRequestException(
        'Session cannot be paused',
      );
    }

    const now = new Date();
    const elapsed = this.getElapsed(session, now);

    if (elapsed >= session.plannedSeconds) {
      return this.complete(keycloakId, id);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.focusSession.update({
        where: { id, userId, status: 'RUNNING' },
        data: {
          status: 'PAUSED',
          elapsedSeconds: elapsed,
          lastResumedAt: null,
        },
      });

      await tx.focusPause.create({
        data: {
          sessionId: id,
          startedAt: now,
        },
      });

      return updated;
    });
  }


  async complete(keycloakId: string, id: string) {
    const userId = await this.getUserId(keycloakId);
    const session = await this.getSession(userId, id);

    if (session.status === 'COMPLETED') return session;

    if (session.status === 'CANCELLED') {
      throw new BadRequestException(
        'Session was cancelled',
      );
    }

    const now = new Date();
    const elapsed = this.getElapsed(session, now);

    if (elapsed < session.plannedSeconds) {
      throw new BadRequestException(
        'Session duration has not been reached',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.focusPause.updateMany({
        where: {
          sessionId: id,
          endedAt: null,
        },
        data: { endedAt: now },
      });

      const updated = await tx.focusSession.update({
        where: {
          id,
          userId,
          status: { in: ['RUNNING', 'PAUSED'] },
        },
        data: {
          status: 'COMPLETED',
          elapsedSeconds: elapsed,
          endedAt: now,
          lastResumedAt: null,
        },
      });

      if (updated.phase === 'FOCUS') {
        await awardExperience(tx, {
          userId,
          sourceKey: `focus:${id}`,
          reason: 'FOCUS_COMPLETED',
          points: XP_REWARDS.FOCUS,
          occurredAt: now,
        });
      }

      return updated;
    });
  }

  async cancel(keycloakId: string, id: string) {
    const userId = await this.getUserId(keycloakId);
    const session = await this.getSession(userId, id);

    if (session.status === 'CANCELLED') return session;

    if (session.status === 'COMPLETED') {
      throw new BadRequestException(
        'Session already completed',
      );
    }

    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      await tx.focusPause.updateMany({
        where: {
          sessionId: id,
          endedAt: null,
        },
        data: { endedAt: now },
      });

      return tx.focusSession.update({
        where: {
          id,
          userId,
          status: { in: ['RUNNING', 'PAUSED'] },
        },
        data: {
          status: 'CANCELLED',
          elapsedSeconds: this.getElapsed(session, now),
          endedAt: now,
          lastResumedAt: null,
        },
      });
    });
  }
}