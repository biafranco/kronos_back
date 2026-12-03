import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { CompleteOnboardingDto } from './dtos/complete-onboarding.dto.js';

@Injectable()
export class OnboardingService {
  constructor(private readonly prisma: PrismaService) {}

  async complete(
    keycloakId: string,
    dto: CompleteOnboardingDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { keycloakId },
        include: { preferences: true },
      });

      if (!user) {
        throw new NotFoundException('User not found');
      }

      if (user.onboardedAt) {
        return user;
      }

      await tx.userPreferences.upsert({
        where: {
          userId: user.id,
        },
        update: {
          ...dto,
        },
        create: {
          userId: user.id,
          ...dto,
        },
      });

      await tx.category.createMany({
        data: this.getDefaultCategories().map((category) => ({
          ...category,
          userId: user.id,
        })),
        skipDuplicates: true,
      });

      return tx.user.update({
        where: {
          id: user.id,
        },
        data: {
          onboardedAt: new Date(),
        },
        include: {
          preferences: true,
        },
      });
    });
  }

  private getDefaultCategories() {
    return [
      {
        name: 'Estudos',
        color: '#38BDF8',
        icon: 'book-open',
      },
      {
        name: 'Trabalho',
        color: '#6366F1',
        icon: 'briefcase',
      },
      {
        name: 'Saúde',
        color: '#F97316',
        icon: 'heart',
      },
      {
        name: 'Pessoal',
        color: '#A855F7',
        icon: 'user',
      },
      {
        name: 'Projetos',
        color: '#22C55E',
        icon: 'target',
      },
    ];
  }
}