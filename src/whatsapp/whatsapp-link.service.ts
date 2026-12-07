import { randomInt } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Origin, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { WhatsAppMetaService } from './whatsapp-meta.service.js';

const lifetime = 10 * 60_000;
const maxAttempts = 5;
const emptyChallenge = {
  linkPhone: null,
  linkIssuedAt: null,
  linkCodeHash: null,
  linkExpiresAt: null,
  linkAttempts: 0,
};

@Injectable()
export class WhatsAppLinkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly meta: WhatsAppMetaService,
  ) {}

  private async userId(keycloakId: string) {
    const user = await this.prisma.user.findUnique({
      where: { keycloakId },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('Usuário não encontrado.');
    return user.id;
  }

  async status(keycloakId: string) {
    const userId = await this.userId(keycloakId);
    const available = this.meta.available;
    const account = await this.prisma.whatsAppAccount.findUnique({
      where: { userId },
      select: {
        active: true,
        phone: true,
        verifiedAt: true,
        linkExpiresAt: true,
        ...(available && { linkAttempts: true, conversationId: true }),
      },
    });
    const linked = Boolean(
      account?.active &&
      account.phone &&
      account.verifiedAt &&
      (!available || account.conversationId),
    );
    return {
      available,
      linked,
      phone: linked ? account?.phone : null,
      verifiedAt: linked ? account?.verifiedAt : null,
      pendingUntil:
        available &&
        account?.linkExpiresAt &&
        account.linkExpiresAt > new Date() &&
        (account.linkAttempts ?? maxAttempts) < maxAttempts
          ? account.linkExpiresAt
          : null,
    };
  }

  async generate(keycloakId: string, value: string) {
    this.meta.requireAvailable();
    const phone = this.meta.recipient(value);
    if (!phone) {
      throw new BadRequestException(
        'Informe um telefone internacional cadastrado como destinatário de teste na Meta.',
      );
    }
    const userId = await this.userId(keycloakId);
    const code = String(randomInt(0, 100_000_000)).padStart(8, '0');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + lifetime);
    await this.prisma.$transaction(async (tx) => {
      // Serialize challenges for this user, including the first request without an account row.
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      const account = await tx.whatsAppAccount.findUnique({
        where: { userId },
      });
      if (account?.active && account.conversationId)
        throw new ConflictException(
          'Desvincule o telefone atual antes de gerar outro código.',
        );
      if (
        account?.linkIssuedAt &&
        now.getTime() - account.linkIssuedAt.getTime() < 60_000
      ) {
        throw new HttpException(
          'Aguarde um minuto antes de gerar outro código.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      const challenge = {
        linkPhone: phone,
        linkIssuedAt: now,
        linkCodeHash: this.meta.linkHash(phone, code),
        linkExpiresAt: expiresAt,
        linkAttempts: 0,
      };
      await tx.whatsAppAccount.upsert({
        where: { userId },
        update: {
          ...challenge,
          active: false,
          phone: null,
          verifiedAt: null,
          conversationId: null,
        },
        create: { userId, ...challenge },
      });
    });
    return { code, expiresAt, testNumber: this.meta.testNumber };
  }

  async unlink(keycloakId: string) {
    const userId = await this.userId(keycloakId);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      const account = await tx.whatsAppAccount.findUnique({
        where: { userId },
        select: { conversationId: true },
      });
      if (account?.conversationId) {
        await tx.aISuggestion.updateMany({
          where: {
            userId,
            status: 'PENDING',
            message: { conversationId: account.conversationId },
          },
          data: { status: 'EXPIRED', resolvedAt: new Date() },
        });
      }
      await tx.whatsAppAccount.updateMany({
        where: { userId },
        data: {
          active: false,
          phone: null,
          verifiedAt: null,
          conversationId: null,
          ...emptyChallenge,
        },
      });
    });
    return { linked: false };
  }

  async history(keycloakId: string) {
    const userId = await this.userId(keycloakId);
    const messages = await this.prisma.whatsAppMessage.findMany({
      where: { account: { userId } },
      select: { id: true, inbound: true, content: true, createdAt: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
    return messages.reverse();
  }

  async redeem(
    phone: string,
    hash: string,
    sentAt: number,
    checkpoint?: (
      tx: Prisma.TransactionClient,
      account: { id: string; conversationId: string } | null,
    ) => Promise<void>,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        const finish = async (
          account: { id: string; conversationId: string } | null,
        ) => {
          await checkpoint?.(tx, account);
          return account;
        };
        if (
          await tx.whatsAppAccount.findUnique({
            where: { phone },
            select: { id: true },
          })
        )
          return finish(null);
        const eligible = {
          active: false,
          linkPhone: phone,
          linkExpiresAt: { gt: now },
          linkIssuedAt: { lte: new Date(sentAt + 999) },
          linkAttempts: { lt: maxAttempts },
        };
        const candidates = await tx.whatsAppAccount.findMany({
          where: { ...eligible, linkCodeHash: hash },
          select: { id: true, userId: true },
          take: 2,
        });
        if (candidates.length !== 1) {
          await tx.whatsAppAccount.updateMany({
            where: { ...eligible, linkCodeHash: { not: hash } },
            data: { linkAttempts: { increment: 1 } },
          });
          return finish(null);
        }
        const [account] = candidates;
        const linked = await tx.whatsAppAccount.updateMany({
          where: { ...eligible, id: account.id, linkCodeHash: hash },
          data: { ...emptyChallenge, phone, active: true, verifiedAt: now },
        });
        if (!linked.count) return finish(null);
        const conversation = await tx.aIConversation.create({
          data: {
            userId: account.userId,
            title: 'WhatsApp',
            origin: Origin.WHATSAPP,
          },
        });
        await tx.whatsAppAccount.update({
          where: { id: account.id },
          data: { conversationId: conversation.id },
        });
        return finish({ id: account.id, conversationId: conversation.id });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002' &&
        !checkpoint
      )
        return null;
      throw error;
    }
  }
}
