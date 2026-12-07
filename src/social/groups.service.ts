import type { HistoryPageDto } from '../shared/dtos/history-page.dto.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { GroupVisibility, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  pairKey,
  publicUser,
  SocialAccessService,
} from './social-access.service.js';

type GroupInput = {
  name: string;
  description?: string;
  visibility: GroupVisibility;
};
const groupFields = {
  id: true,
  name: true,
  description: true,
  visibility: true,
  _count: { select: { members: { where: { leftAt: null } } } },
} satisfies Prisma.GroupSelect;

@Injectable()
export class GroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: SocialAccessService,
  ) {}

  async list(userId: string, { after, limit = 50 }: HistoryPageDto = {}) {
    const cursor = after
      ? { groupId_userId: { groupId: after, userId } }
      : undefined;
    if (after) await this.access.member(this.prisma, userId, after);
    const memberships = await this.prisma.groupMember.findMany({
      where: { userId, leftAt: null, group: { archivedAt: null } },
      select: { role: true, group: { select: groupFields } },
      orderBy: [{ joinedAt: 'desc' }, { groupId: 'desc' }],
      take: limit,
      ...(cursor && { cursor, skip: 1 }),
    });
    return memberships.map(({ role, group }) => ({ ...group, role }));
  }

  search(userId: string, query?: string) {
    return this.prisma.group.findMany({
      where: {
        visibility: 'PUBLIC',
        archivedAt: null,
        ...(query && { name: { contains: query, mode: 'insensitive' } }),
        members: { none: { userId, leftAt: null } },
      },
      select: groupFields,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: 25,
    });
  }

  async detail(userId: string, id: string) {
    const member = await this.access.member(this.prisma, userId, id);
    const group = await this.prisma.group.findUniqueOrThrow({
      where: { id },
      select: {
        ...groupFields,
        members: {
          where: { leftAt: null },
          select: { role: true, user: { select: publicUser } },
          orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
        },
      },
    });
    return { ...group, role: member.role };
  }

  create(userId: string, data: GroupInput) {
    return this.prisma.group.create({
      data: {
        ...data,
        creatorId: userId,
        members: { create: { userId, role: 'OWNER' } },
      },
      select: { id: true },
    });
  }

  edit(userId: string, id: string, data: GroupInput) {
    return this.access.transaction(async (tx) => {
      await this.access.manage(tx, userId, id);
      return tx.group.update({
        where: { id },
        data: { ...data, description: data.description ?? null },
        select: { id: true },
      });
    });
  }

  remove(userId: string, id: string) {
    return this.access.transaction(async (tx) => {
      const member = await this.access.member(tx, userId, id);
      if (member.role !== 'OWNER')
        throw new ForbiddenException(
          'Apenas o proprietário pode arquivar o grupo.',
        );
      const now = new Date();
      if (
        await tx.competition.count({
          where: {
            groupId: id,
            status: { in: ['OPEN', 'ACTIVE'] },
            endsAt: { gt: now },
          },
        })
      ) {
        throw new ConflictException(
          'Aguarde o encerramento das competições para arquivar o grupo.',
        );
      }
      await tx.group.update({ where: { id }, data: { archivedAt: now } });
      await tx.groupInvitation.updateMany({
        where: { groupId: id, revokedAt: null, uses: 0 },
        data: { revokedAt: now },
      });
      return { id };
    });
  }

  private activate(
    db: Prisma.TransactionClient,
    groupId: string,
    userId: string,
  ) {
    return db.groupMember.upsert({
      where: { groupId_userId: { groupId, userId } },
      create: { groupId, userId },
      update: { leftAt: null },
      select: { id: true },
    });
  }

  join(userId: string, id: string) {
    return this.access.transaction(async (tx) => {
      const group = await tx.group.findUnique({
        where: { id, visibility: 'PUBLIC', archivedAt: null },
        select: { id: true },
      });
      if (!group) throw new NotFoundException('Grupo público indisponível.');
      await this.activate(tx, id, userId);
      return { id };
    });
  }

  async leave(userId: string, id: string) {
    return this.access.transaction(async (tx) => {
      const member = await this.access.member(tx, userId, id);
      if (member.role === 'OWNER')
        throw new ConflictException(
          'Transfira a propriedade ou exclua o grupo.',
        );
      await tx.groupMember.update({
        where: { id: member.id },
        data: { leftAt: new Date(), role: 'MEMBER' },
      });
      return { id };
    });
  }

  async setRole(
    userId: string,
    id: string,
    target: string,
    role: 'OWNER' | 'ADMIN' | 'MEMBER',
  ) {
    if (userId === target)
      throw new BadRequestException('Escolha outro participante.');
    return this.access.transaction(async (tx) => {
      const owner = await this.access.member(tx, userId, id);
      if (owner.role !== 'OWNER')
        throw new ForbiddenException(
          'Apenas o proprietário pode alterar funções.',
        );
      const member = await this.access.member(tx, target, id);
      if (role === 'OWNER')
        await tx.groupMember.update({
          where: { id: owner.id },
          data: { role: 'ADMIN' },
        });
      await tx.groupMember.update({ where: { id: member.id }, data: { role } });
      return { id };
    });
  }

  async removeMember(userId: string, id: string, target: string) {
    if (userId === target)
      throw new BadRequestException('Use a opção Sair do grupo.');
    return this.access.transaction(async (tx) => {
      const actor = await this.access.manage(tx, userId, id);
      const member = await this.access.member(tx, target, id);
      if (
        member.role === 'OWNER' ||
        (actor.role === 'ADMIN' && member.role !== 'MEMBER')
      ) {
        throw new ForbiddenException(
          'Você não pode remover este participante.',
        );
      }
      await tx.groupMember.update({
        where: { id: member.id },
        data: { leftAt: new Date(), role: 'MEMBER' },
      });
      return { id };
    });
  }

  invite(userId: string, id: string, target: string) {
    if (userId === target) throw new BadRequestException('Escolha um amigo.');
    return this.access.transaction(async (tx) => {
      await this.access.manage(tx, userId, id);
      await this.access.unblocked(tx, userId, target);
      const friendship = await tx.friendship.findUnique({
        where: { pairKey: pairKey(userId, target), status: 'ACCEPTED' },
        select: { id: true },
      });
      if (!friendship) throw new ForbiddenException('Convide apenas amigos.');
      if (
        await tx.groupMember.findUnique({
          where: {
            groupId_userId: { groupId: id, userId: target },
            leftAt: null,
          },
        })
      ) {
        throw new ConflictException('Essa pessoa já participa do grupo.');
      }
      const existing = await tx.groupInvitation.findFirst({
        where: {
          groupId: id,
          recipientId: target,
          revokedAt: null,
          uses: 0,
          expiresAt: { gt: new Date() },
        },
        select: { id: true },
      });
      if (existing) return existing;
      return tx.groupInvitation.create({
        data: {
          groupId: id,
          creatorId: userId,
          recipientId: target,
          codeHash: randomUUID(),
          maxUses: 1,
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
        },
        select: { id: true },
      });
    });
  }

  invitations(userId: string) {
    return this.prisma.groupInvitation.findMany({
      where: {
        recipientId: userId,
        group: { archivedAt: null },
        revokedAt: null,
        uses: 0,
        expiresAt: { gt: new Date() },
        creator: {
          blocks: { none: { blockedId: userId } },
          blockedBy: { none: { blockerId: userId } },
        },
      },
      select: {
        id: true,
        group: { select: { id: true, name: true } },
        creator: { select: publicUser },
        expiresAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  decideInvite(userId: string, id: string, accept: boolean) {
    return this.access.transaction(async (tx) => {
      const inv = await tx.groupInvitation.findUnique({
        where: { id, recipientId: userId, group: { archivedAt: null } },
      });
      if (
        !inv ||
        inv.revokedAt ||
        inv.uses ||
        !inv.expiresAt ||
        inv.expiresAt <= new Date()
      ) {
        throw new NotFoundException('Convite indisponível ou expirado.');
      }
      if (accept) {
        await this.access.unblocked(tx, userId, inv.creatorId);
        await this.access.manage(tx, inv.creatorId, inv.groupId);
        await this.activate(tx, inv.groupId, userId);
      }
      await tx.groupInvitation.update({
        where: { id },
        data: accept ? { uses: { increment: 1 } } : { revokedAt: new Date() },
      });
      return { id: inv.groupId };
    });
  }
}
