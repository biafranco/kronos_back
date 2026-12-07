import {
  ConflictException,
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma, type GroupRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';

export const publicUser = {
  id: true,
  name: true,
  username: true,
  avatarUrl: true,
} satisfies Prisma.UserSelect;
export const pairKey = (first: string, second: string) =>
  [first, second].sort().join(':');
export const manager = (role: GroupRole) =>
  role === 'OWNER' || role === 'ADMIN';

@Injectable()
export class SocialAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async userId(subject: string) {
    const user = await this.prisma.user.findUnique({
      where: { keycloakId: subject },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('Conta não encontrada.');
    return user.id;
  }

  async member(db: Prisma.TransactionClient, userId: string, groupId: string) {
    const member = await db.groupMember.findUnique({
      where: {
        groupId_userId: { groupId, userId },
        leftAt: null,
        group: { archivedAt: null },
      },
    });
    if (!member) throw new NotFoundException('Grupo indisponível.');
    return member;
  }

  async manage(db: Prisma.TransactionClient, userId: string, groupId: string) {
    const member = await this.member(db, userId, groupId);
    if (!manager(member.role))
      throw new ForbiddenException('Você não pode administrar este grupo.');
    return member;
  }

  async unblocked(db: Prisma.TransactionClient, first: string, second: string) {
    const blocked = await db.userBlock.findFirst({
      where: {
        OR: [
          { blockerId: first, blockedId: second },
          { blockerId: second, blockedId: first },
        ],
      },
      select: { id: true },
    });
    if (blocked) throw new NotFoundException('Pessoa indisponível.');
  }

  async transaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(run, {
          isolationLevel: 'Serializable',
          timeout: 15_000,
        });
      } catch (error) {
        if (
          !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          !['P2034', 'P2002'].includes(error.code)
        )
          throw error;
        if (attempt >= 2)
          throw new ConflictException(
            'Os dados mudaram. Atualize a tela e tente novamente.',
          );
      }
    }
  }
}
