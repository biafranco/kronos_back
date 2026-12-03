import {
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';

import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';

import {
  CreateCategoryDto,
  UpdateCategoryDto,
} from './dtos/category.dto.js';

@Injectable()
export class CategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  private async getUserId(keycloakId: string) {
    const user = await this.prisma.user.findUnique({
      where: { keycloakId },
      select: { id: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user.id;
  }

  async findAll(keycloakId: string) {
    const userId = await this.getUserId(keycloakId);

    return this.prisma.category.findMany({
      where: { userId },
      orderBy: { name: 'asc' },
    });
  }

  async create(
    keycloakId: string,
    dto: CreateCategoryDto,
  ) {
    const userId = await this.getUserId(keycloakId);

    try {
      return await this.prisma.category.create({
        data: {
          ...dto,
          userId,
        },
      });
    } catch (error) {
      this.handleError(error);
    }
  }

  async update(
    keycloakId: string,
    id: string,
    dto: UpdateCategoryDto,
  ) {
    const userId = await this.getUserId(keycloakId);

    try {
      return await this.prisma.category.update({
        where: { id, userId },
        data: dto,
      });
    } catch (error) {
      this.handleError(error);
    }
  }

  async remove(keycloakId: string, id: string) {
    const userId = await this.getUserId(keycloakId);

    try {
      await this.prisma.category.delete({
        where: { id, userId },
      });

      return { success: true };
    } catch (error) {
      this.handleError(error);
    }
  }

  private handleError(error: unknown): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError
    ) {
      if (error.code === 'P2002') {
        throw new ConflictException(
          'Category already exists',
        );
      }

      if (error.code === 'P2025') {
        throw new NotFoundException(
          'Category not found',
        );
      }
    }

    throw error;
  }
}