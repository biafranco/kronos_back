import type { HistoryPageDto } from '../shared/dtos/history-page.dto.js';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { awardExperience } from '../gamification/utils/experience.utils.js';
import { XP_REWARDS } from '../gamification/gamification.constants.js';
import { Prisma, type FocusSession } from '@prisma/client';
import { lockActivityOwner } from '../shared/utils/lock-activity-owner.js';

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

  private async getSession(tx: Prisma.TransactionClient, userId: string, id: string) {
    const session = await tx.focusSession.findFirst({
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

  async findAll(keycloakId: string, { after, limit }: HistoryPageDto = {}) {
    const userId = await this.getUserId(keycloakId);

    const where = { userId };
    if (after && !await this.prisma.focusSession.findFirst({ where: { ...where, id: after }, select: { id: true } })) {
      throw new NotFoundException('Página indisponível.');
    }
    return this.prisma.focusSession.findMany({
      where,
      take: limit ?? 50,
      ...(after && { cursor: { id: after }, skip: 1 }),
      include: {
        task: true,
        subtask: true,
        pauses: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async findActive(keycloakId: string) {
    const userId = await this.getUserId(keycloakId);

    return this.prisma.$transaction(async (tx) => {
      await lockActivityOwner(tx, userId);
      const session = await tx.focusSession.findFirst({
        where: { userId, status: { in: ['RUNNING', 'PAUSED'] } },
        include: { task: { select: { title: true } }, subtask: { select: { title: true } } },
        orderBy: { createdAt: 'desc' },
      });
      const now = new Date();
      if (
        session?.status === 'RUNNING' &&
        this.getElapsed(session, now) >= session.plannedSeconds
      ) {
        await this.finish(tx, session, 'COMPLETED', now);
        return null;
      }
      return session;
    });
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

    try {
      return await this.prisma.focusSession.create({
        data: {
          phase: dto.phase,
          plannedSeconds: dto.plannedSeconds,
          taskId: dto.taskId,
          subtaskId: dto.subtaskId,
          userId,
          status: 'PAUSED',
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('There is already an active focus session');
      }
      throw error;
    }
  }

  private async transition(
    keycloakId: string,
    id: string,
    change: (tx: Prisma.TransactionClient, session: FocusSession, now: Date) => Promise<FocusSession>,
  ) {
    const userId = await this.getUserId(keycloakId);
    return this.prisma.$transaction(async (tx) => {
      await lockActivityOwner(tx, userId);
      const session = await this.getSession(tx, userId, id);
      return change(tx, session, new Date());
    });
  }

  async resume(keycloakId: string, id: string) {
    return this.transition(keycloakId, id, async (tx, session, now) => {
      if (session.status === 'RUNNING') return session;
      if (session.status !== 'PAUSED') {
        throw new BadRequestException('Session cannot be resumed');
      }

      await this.closePause(tx, id, now);
      return tx.focusSession.update({
        where: { id },
        data: {
          status: 'RUNNING',
          startedAt: session.startedAt ?? now,
          lastResumedAt: now,
        },
      });
    });
  }

  async pause(keycloakId: string, id: string) {
    return this.transition(keycloakId, id, async (tx, session, now) => {
      if (session.status === 'PAUSED') return session;
      if (session.status !== 'RUNNING') {
        throw new BadRequestException('Session cannot be paused');
      }

      const elapsed = this.getElapsed(session, now);
      if (elapsed >= session.plannedSeconds) {
        return this.finish(tx, session, 'COMPLETED', now);
      }

      const updated = await tx.focusSession.update({
        where: { id },
        data: { status: 'PAUSED', elapsedSeconds: elapsed, lastResumedAt: null },
      });
      await tx.focusPause.create({ data: { sessionId: id, startedAt: now } });
      return updated;
    });
  }

  async complete(keycloakId: string, id: string) {
    return this.transition(keycloakId, id, async (tx, session, now) => {
      if (session.status === 'COMPLETED') return session;
      if (session.status === 'CANCELLED') {
        throw new BadRequestException('Session was cancelled');
      }
      if (this.getElapsed(session, now) < session.plannedSeconds) {
        throw new BadRequestException('Session duration has not been reached');
      }
      return this.finish(tx, session, 'COMPLETED', now);
    });
  }

  async cancel(keycloakId: string, id: string) {
    return this.transition(keycloakId, id, async (tx, session, now) => {
      if (session.status === 'CANCELLED') return session;
      if (session.status === 'COMPLETED') {
        throw new BadRequestException('Session already completed');
      }
      return this.finish(tx, session, 'CANCELLED', now);
    });
  }

  private async closePause(tx: Prisma.TransactionClient, id: string, now: Date) {
    await tx.focusPause.updateMany({
      where: { sessionId: id, endedAt: null },
      data: { endedAt: now },
    });
  }

  private async finish(
    tx: Prisma.TransactionClient,
    session: FocusSession,
    status: 'COMPLETED' | 'CANCELLED',
    now: Date,
  ) {
    await this.closePause(tx, session.id, now);
    const updated = await tx.focusSession.update({
      where: { id: session.id },
      data: {
        status,
        elapsedSeconds: this.getElapsed(session, now),
        endedAt: now,
        lastResumedAt: null,
      },
    });
    if (status === 'COMPLETED' && session.phase === 'FOCUS') {
      await awardExperience(tx, {
        userId: session.userId,
        sourceKey: `focus:${session.id}`,
        reason: 'FOCUS_COMPLETED',
        points: XP_REWARDS.FOCUS,
        occurredAt: now,
      });
    }
    return updated;
  }
}
