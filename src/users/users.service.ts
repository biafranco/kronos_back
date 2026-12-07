import {
  Injectable,
  UnauthorizedException,
  ConflictException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';
import { UpdateUserPreferencesDto } from './dtos/update-user-preferences.dto.js';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async syncUser(authUser: AuthenticatedUser) {
    const {
      sub,
      email,
      preferred_username,
      name,
      given_name,
      family_name,
    } = authUser;

    if (!email || !preferred_username) {
      throw new UnauthorizedException(
        'Required user information is missing',
      );
    }

    const fullName =
      name ||
      [given_name, family_name].filter(Boolean).join(' ') ||
      preferred_username;

    const sync = () => this.prisma.$transaction(async (tx) => {
      const user = await tx.user.upsert({
        where: { keycloakId: sub },
        update: { email, username: preferred_username, name: fullName },
        create: { keycloakId: sub, email, username: preferred_username, name: fullName },
      });
      const preferences = await tx.userPreferences.upsert({
        where: { userId: user.id },
        update: {},
        create: { userId: user.id },
      });
      return {
        id: user.id, username: user.username, name: user.name, email: user.email,
        timezone: user.timezone, avatarUrl: user.avatarUrl, onboardedAt: user.onboardedAt,
        preferences,
      };
    });
    const isUniqueConflict = (error: unknown) =>
      error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

    try {
      return await sync();
    } catch (error) {
      if (!isUniqueConflict(error)) throw error;
      const sameIdentity = await this.prisma.user.findUnique({ where: { keycloakId: sub }, select: { id: true } });
      if (sameIdentity) {
        // Another tab may have committed the initial identity while this transaction was waiting.
        try {
          return await sync();
        } catch (retryError) {
          if (!isUniqueConflict(retryError)) throw retryError;
        }
      }
      throw new ConflictException('Email or username already registered');
    }
  }

  async updatePreferences(
    authUser: AuthenticatedUser,
    dto: UpdateUserPreferencesDto,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { keycloakId: authUser.sub },
      select: { id: true },
    });
    if (!user) throw new UnauthorizedException('User not found');

    const { dailyWorkloadLimitMinutes, discoverableByEmail } = dto;
    const preferences = {
      ...(dailyWorkloadLimitMinutes !== undefined && { dailyWorkloadLimitMinutes }),
      ...(discoverableByEmail !== undefined && { discoverableByEmail }),
    };
    return this.prisma.userPreferences.upsert({
      where: { userId: user.id },
      update: preferences,
      create: { userId: user.id, ...preferences },
    });
  }
}
