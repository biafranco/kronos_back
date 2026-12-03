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

    try {
      return await this.prisma.user.upsert({
        where: {
          keycloakId: sub,
        },
        update: {
          email,
          username: preferred_username,
          name: fullName,
        },
        create: {
          keycloakId: sub,
          email,
          username: preferred_username,
          name: fullName,
          preferences: {
            create: {},
          },
        },
        include: {
          preferences: true,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Email or username already registered',
        );
      }

      throw error;
    }
  }

  async updatePreferences(
  authUser: AuthenticatedUser,
  dto: UpdateUserPreferencesDto,
) {
  const user = await this.prisma.user.findUnique({
    where: {
      keycloakId: authUser.sub,
    },
    select: {
      id: true,
    },
  });

  if (!user) {
    throw new UnauthorizedException(
      'User not found',
    );
  }

  return this.prisma.userPreferences.upsert({
    where: {
      userId: user.id,
    },
    update: {
      dailyWorkloadLimitMinutes:
        dto.dailyWorkloadLimitMinutes,
    },
    create: {
      userId: user.id,
      dailyWorkloadLimitMinutes:
        dto.dailyWorkloadLimitMinutes,
    },
  });
  }
}