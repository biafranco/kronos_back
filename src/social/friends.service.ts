import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  pairKey,
  publicUser,
  SocialAccessService,
} from './social-access.service.js';

const people = {
  requester: { select: publicUser },
  recipient: { select: publicUser },
} as const;

@Injectable()
export class FriendsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: SocialAccessService,
  ) {}

  async list(userId: string) {
    const [relations, blocked] = await Promise.all([
      this.prisma.friendship.findMany({
        where: {
          OR: [{ requesterId: userId }, { recipientId: userId }],
          status: { in: ['PENDING', 'ACCEPTED'] },
        },
        include: people,
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.userBlock.findMany({
        where: { blockerId: userId },
        select: { blocked: { select: publicUser } },
      }),
    ]);
    const relation = (row: (typeof relations)[number]) => ({
      id: row.id,
      person: row.requesterId === userId ? row.recipient : row.requester,
    });
    return {
      friends: relations
        .filter((row) => row.status === 'ACCEPTED')
        .map(relation),
      incoming: relations
        .filter((row) => row.status === 'PENDING' && row.recipientId === userId)
        .map(relation),
      outgoing: relations
        .filter((row) => row.status === 'PENDING' && row.requesterId === userId)
        .map(relation),
      blocked: blocked.map((row) => row.blocked),
    };
  }

  async search(userId: string, query: string) {
    const users = await this.prisma.user.findMany({
      where: {
        id: { not: userId },
        email: { equals: query.trim(), mode: 'insensitive' },
        blocks: { none: { blockedId: userId } },
        blockedBy: { none: { blockerId: userId } },
      },
      select: publicUser,
      take: 25,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const relations = await this.prisma.friendship.findMany({
      where: {
        pairKey: { in: users.map((person) => pairKey(userId, person.id)) },
        status: { in: ['PENDING', 'ACCEPTED'] },
      },
      select: { pairKey: true, status: true, requesterId: true },
    });
    const byPair = new Map(relations.map((row) => [row.pairKey, row]));
    return users.map((person) => {
      const row = byPair.get(pairKey(userId, person.id));
      const relationship = !row
        ? 'NONE'
        : row.status === 'ACCEPTED'
          ? 'FRIEND'
          : row.requesterId === userId
            ? 'OUTGOING'
            : 'INCOMING';
      return { ...person, relationship };
    });
  }

  async profile(userId: string, target: string) {
    await this.access.unblocked(this.prisma, userId, target);
    const person = await this.prisma.user.findUnique({
      where: { id: target },
      select: { ...publicUser, preferences: { select: { shareStats: true } } },
    });
    if (!person) throw new NotFoundException('Perfil indisponível.');
    const { preferences, ...profile } = person;
    if (!preferences?.shareStats) return { ...profile, stats: null };
    const [tasks, goals, focus] = await Promise.all([
      this.prisma.task.count({
        where: { userId: target, status: 'COMPLETED' },
      }),
      this.prisma.goal.count({
        where: { userId: target, completedAt: { not: null } },
      }),
      this.prisma.focusSession.aggregate({
        where: { userId: target, phase: 'FOCUS', status: 'COMPLETED' },
        _sum: { elapsedSeconds: true },
      }),
    ]);
    return {
      ...profile,
      stats: {
        tasks,
        goals,
        focusMinutes: Math.floor((focus._sum.elapsedSeconds ?? 0) / 60),
      },
    };
  }

  async request(userId: string, target: string) {
    if (userId === target)
      throw new BadRequestException('Escolha outra pessoa.');
    return this.access.transaction(async (tx) => {
      await this.access.unblocked(tx, userId, target);
      const person = await tx.user.findUnique({
        where: { id: target },
        select: { id: true },
      });
      if (!person) throw new NotFoundException('Pessoa indisponível.');
      const key = pairKey(userId, target);
      const existing = await tx.friendship.findUnique({
        where: { pairKey: key },
      });
      if (existing?.status === 'ACCEPTED')
        throw new ConflictException('Vocês já são amigos.');
      if (existing?.status === 'PENDING') {
        if (existing.requesterId === userId) return { id: existing.id };
        throw new ConflictException(
          'Já existe uma solicitação recebida dessa pessoa.',
        );
      }
      return tx.friendship.upsert({
        where: { pairKey: key },
        create: { pairKey: key, requesterId: userId, recipientId: target },
        update: { requesterId: userId, recipientId: target, status: 'PENDING' },
        select: { id: true },
      });
    });
  }

  async decide(userId: string, id: string, status: 'ACCEPTED' | 'REJECTED') {
    return this.access.transaction(async (tx) => {
      const relation = await tx.friendship.findUnique({
        where: { id, recipientId: userId },
      });
      if (!relation) throw new NotFoundException('Solicitação indisponível.');
      await this.access.unblocked(tx, userId, relation.requesterId);
      if (relation.status === status) return { id };
      if (relation.status !== 'PENDING')
        throw new ConflictException('Solicitação já encerrada.');
      await tx.friendship.update({ where: { id }, data: { status } });
      return { id };
    });
  }

  async remove(userId: string, id: string) {
    const result = await this.prisma.friendship.updateMany({
      where: {
        id,
        OR: [
          { status: 'PENDING', requesterId: userId },
          {
            status: 'ACCEPTED',
            OR: [{ requesterId: userId }, { recipientId: userId }],
          },
        ],
      },
      data: { status: 'REJECTED' },
    });
    if (!result.count)
      throw new NotFoundException('Solicitação ou amizade indisponível.');
    return { id };
  }

  async block(userId: string, target: string) {
    if (userId === target)
      throw new BadRequestException('Escolha outra pessoa.');
    return this.access.transaction(async (tx) => {
      if (
        !(await tx.user.findUnique({
          where: { id: target },
          select: { id: true },
        }))
      ) {
        throw new NotFoundException('Pessoa indisponível.');
      }
      await tx.userBlock.upsert({
        where: {
          blockerId_blockedId: { blockerId: userId, blockedId: target },
        },
        create: { blockerId: userId, blockedId: target },
        update: {},
      });
      await tx.friendship.updateMany({
        where: {
          pairKey: pairKey(userId, target),
          status: { in: ['PENDING', 'ACCEPTED'] },
        },
        data: { status: 'REJECTED' },
      });
      return { id: target };
    });
  }

  async unblock(userId: string, target: string) {
    await this.prisma.userBlock.deleteMany({
      where: { blockerId: userId, blockedId: target },
    });
    return { id: target };
  }
}
