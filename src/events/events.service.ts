import { Origin, type Prisma } from '@prisma/client';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';

import {
  CreateEventDto,
  UpdateEventDto,
} from './dtos/event.dto.js';

@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  private async getUserId(keycloakId: string, db: Prisma.TransactionClient = this.prisma) {
    const user = await db.user.findUnique({
      where: { keycloakId },
      select: { id: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user.id;
  }

  private async getEvent(
    userId: string,
    id: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const event = await db.event.findFirst({
      where: { id, userId },
      include: { category: true },
    });

    if (!event) {
      throw new NotFoundException('Event not found');
    }

    return event;
  }

  private validatePeriod(
    startsAt: Date,
    endsAt: Date,
  ) {
    if (
      !Number.isFinite(startsAt.getTime()) ||
      !Number.isFinite(endsAt.getTime()) ||
      endsAt <= startsAt
    ) {
      throw new BadRequestException(
        'End date must be after start date',
      );
    }
  }

  private async validateCategory(
    userId: string,
    categoryId?: string | null, db: Prisma.TransactionClient = this.prisma) {
    if (!categoryId) return;

    const category =
      await db.category.findFirst({
        where: {
          id: categoryId,
          userId,
        },
      });

    if (!category) {
      throw new NotFoundException(
        'Category not found',
      );
    }
  }

  async findAll(keycloakId: string) {
    const userId = await this.getUserId(keycloakId);

    return this.prisma.event.findMany({
      where: { userId },
      include: { category: true },
      orderBy: { startsAt: 'asc' },
    });
  }

  async findOne(
    keycloakId: string,
    id: string,
  ) {
    const userId = await this.getUserId(keycloakId);

    return this.getEvent(userId, id);
  }

  async create(
    keycloakId: string,
    dto: CreateEventDto,
    db: Prisma.TransactionClient = this.prisma,
    origin: Origin = Origin.MANUAL,
  ) {
    const userId = await this.getUserId(keycloakId, db);

    await this.validateCategory(
      userId,
      dto.categoryId,
      db,
    );

    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(dto.endsAt);

    this.validatePeriod(startsAt, endsAt);

    return db.event.create({
      data: {
        ...dto,
        origin,
        startsAt,
        endsAt,
        userId,
      },
      include: { category: true },
    });
  }

  async update(
    keycloakId: string,
    id: string,
    dto: UpdateEventDto,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const userId = await this.getUserId(keycloakId, db);
    const event = await this.getEvent(userId, id, db);

    await this.validateCategory(
      userId,
      dto.categoryId,
      db,
    );

    const startsAt =
      dto.startsAt !== undefined
        ? new Date(dto.startsAt)
        : event.startsAt;

    const endsAt =
      dto.endsAt !== undefined
        ? new Date(dto.endsAt)
        : event.endsAt;

    this.validatePeriod(startsAt, endsAt);

    return db.event.update({
      where: { id, userId },
      data: {
        ...dto,
        startsAt,
        endsAt,
      },
      include: { category: true },
    });
  }

  async remove(
    keycloakId: string,
    id: string,
  ) {
    const userId = await this.getUserId(keycloakId);

    await this.getEvent(userId, id);

    await this.prisma.event.delete({
      where: { id, userId },
    });

    return { success: true };
  }
}