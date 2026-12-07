import { randomInt } from 'node:crypto';
import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service.js';

@Injectable()
export class AIRateLimitService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async withConversationLease<T>(
    conversationId: string,
    generate: () => Promise<T>,
  ): Promise<T> {
    const key = `conversation-generation:${conversationId}`;
    const token = randomInt(1, 2_147_483_647);
    const now = Math.floor(Date.now() / 1000);
    const deadline = now + 120;
    const claimed = await this.prisma.$executeRaw`
      INSERT INTO "AIRateLimit" ("key", "window", "count") VALUES (${key}, ${deadline}, ${token})
      ON CONFLICT ("key") DO UPDATE SET "window" = EXCLUDED."window", "count" = EXCLUDED."count"
      WHERE "AIRateLimit"."window" <= ${now}
    `;
    if (!claimed)
      throw new ConflictException('Esta conversa ainda está sendo processada.');
    try {
      return await generate();
    } finally {
      // A completed response is still valid if release fails. The lease expires on its own.
      await this.prisma.aIRateLimit
        .deleteMany({ where: { key, count: token, window: deadline } })
        .catch(() => undefined);
    }
  }

  async consume(userId: string, dashboard = false) {
    const now = Date.now();
    const minute = 60_000;
    const day = 86_400_000;
    const limits = [
      {
        key: 'global:day',
        duration: day,
        max: this.limit('AI_GLOBAL_DAILY_LIMIT', 100),
      },
      {
        key: 'global:minute',
        duration: minute,
        max: this.limit('AI_GLOBAL_MINUTE_LIMIT', 15),
      },
      {
        key: `user:${userId}:day`,
        duration: day,
        max: this.limit('AI_USER_DAILY_LIMIT', 20),
      },
      {
        key: `user:${userId}:minute`,
        duration: minute,
        max: this.limit('AI_USER_MINUTE_LIMIT', 3),
      },
    ];
    if (dashboard)
      limits.push({
        key: `dashboard:${userId}`,
        duration: 15 * minute,
        max: 1,
      });

    await this.prisma.$transaction(async (tx) => {
      for (const { key, duration, max } of limits) {
        const window = Math.floor(now / duration);
        const updated = await tx.$executeRaw`
          INSERT INTO "AIRateLimit" ("key", "window", "count") VALUES (${key}, ${window}, 1)
          ON CONFLICT ("key") DO UPDATE SET
            "window" = EXCLUDED."window",
            "count" = CASE WHEN "AIRateLimit"."window" = EXCLUDED."window"
                           THEN "AIRateLimit"."count" + 1 ELSE 1 END
          WHERE "AIRateLimit"."window" < EXCLUDED."window"
             OR ("AIRateLimit"."window" = EXCLUDED."window" AND "AIRateLimit"."count" < ${max})
        `;
        if (!updated) {
          const seconds = Math.ceil(((window + 1) * duration - now) / 1000);
          throw new HttpException(
            `Limite de uso da IA atingido. Tente novamente em ${Math.ceil(seconds / 60)} min.`,
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
      }
    });
  }

  private limit(key: string, fallback: number) {
    const value = Number(this.config.get<string>(key));
    return Number.isInteger(value) && value > 0 && value <= 1_000_000
      ? value
      : fallback;
  }
}
