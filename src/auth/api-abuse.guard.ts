import { type CanActivate, type ExecutionContext, HttpException, Injectable } from '@nestjs/common';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from './types/authenticated-user.type.js';

@Injectable()
export class ApiAbuseGuard implements CanActivate {
  constructor(private readonly db: PrismaService) {}

  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest & { user?: AuthenticatedUser }>();
    const user = request.user;
    // Exempt only public routes, handled by the preceding identity guard.
    if (!user) return true;

    const route = request.routeOptions.url;
    const search = request.method === 'GET' && route === '/api/social/people';
    const invite = request.method === 'POST' && route === '/api/social/friends/requests';
    const limit = search ? 8 : invite ? 6 : request.method === 'GET' ? 180 : 90;
    const scope = search ? 'people' : invite ? 'friends' : request.method === 'GET' ? 'read' : 'write';
    const key = `api:${scope}:${user.sub}`;
    const now = Date.now();
    const duration = invite ? 3600000 : 60000;
    const window = Math.floor(now / duration);
    const updated = await this.db.$executeRaw`
      INSERT INTO "AIRateLimit" ("key", "window", "count") VALUES (${key}, ${window}, 1)
      ON CONFLICT ("key") DO UPDATE SET
        "window" = EXCLUDED."window",
        "count" = CASE WHEN "AIRateLimit"."window" = EXCLUDED."window"
                       THEN "AIRateLimit"."count" + 1 ELSE 1 END
      WHERE "AIRateLimit"."window" < EXCLUDED."window"
         OR ("AIRateLimit"."window" = EXCLUDED."window" AND "AIRateLimit"."count" < ${limit})
    `;
    if (!updated) {
      http.getResponse<FastifyReply>().header('Retry-After', Math.ceil(((window + 1) * duration - now) / 1000));
      throw new HttpException('Limite de requisições atingido. Tente novamente mais tarde.', 429);
    }
    return true;
  }
}
