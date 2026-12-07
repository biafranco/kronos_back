import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PUBLIC_ROUTE } from '../../decorators/public-route.js';
import type { FastifyRequest } from 'fastify';
import { AuthService } from '../../auth.service.js';
import type { AuthenticatedUser } from '../../types/authenticated-user.type.js';

@Injectable()
export class JwtGuard implements CanActivate {
  constructor(private readonly authService: AuthService, private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, [context.getHandler(), context.getClass()])) return true;
    const request = context.switchToHttp().getRequest<
      FastifyRequest & { user?: AuthenticatedUser }
    >();

    const authorization = request.headers.authorization;

    const token = /^Bearer ([A-Za-z0-9._-]{1,16384})$/i.exec(authorization ?? '')?.[1];

    if (!token) {
      throw new UnauthorizedException('Access token required');
    }

    request.user = await this.authService.validateToken(token);

    return true;
  }
}