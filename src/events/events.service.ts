import { Origin, type Prisma } from '@prisma/client';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DateTime } from 'luxon';
import { lockActivityOwner } from '../shared/utils/lock-activity-owner.js';
import { CalendarService } from '../calendar/calendar.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  agendaOwner,
  agendaWindow,
  assertRevision,
  overlappingPeriod,
  readInstant,
  rethrowAgendaWrite,
  revisionConflict,
  validateInterval,
} from '../shared/utils/agenda-time.js';
import type {
  CreateEventDto,
  EventListDto,
  UpdateEventDto,
} from './dtos/event.dto.js';

@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly calendar: CalendarService,
  ) {}

  private async validateCategory(
    db: Prisma.TransactionClient,
    userId: string,
    categoryId?: string | null,
  ) {
    if (
      categoryId &&
      !(await db.category.findUnique({
        where: { id: categoryId, userId },
        select: { id: true },
      }))
    ) {
      throw new NotFoundException('Categoria não encontrada.');
    }
  }

  private validateAllDay(startsAt: Date, endsAt: Date, timezone: string) {
    const boundaries = [startsAt, endsAt].map((value) =>
      DateTime.fromJSDate(value, { zone: timezone }),
    );
    if (
      boundaries.some(
        (day) =>
          !day.isValid || day.toMillis() !== day.startOf('day').toMillis(),
      )
    ) {
      throw new BadRequestException(
        'Compromissos de dia inteiro devem começar e terminar no início do dia local.',
      );
    }
  }

  async findAll(keycloakId: string, { from, to, upcoming }: EventListDto = {}) {
    const user = await agendaOwner(this.prisma, keycloakId);
    if (
      (from === undefined) !== (to === undefined) ||
      (upcoming && from !== undefined)
    ) {
      throw new BadRequestException(
        'Informe início e fim juntos ou consulte somente os próximos compromissos.',
      );
    }
    const window =
      from !== undefined && to !== undefined
        ? agendaWindow(from, to, user.timezone)
        : null;
    const period = window
      ? overlappingPeriod(window.from.toJSDate(), window.until.toJSDate())
      : {};
    return this.prisma.event.findMany({
      where: {
        userId: user.id,
        ...(upcoming ? { endsAt: { gt: new Date() } } : period),
      },
      include: { category: true },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      ...(upcoming && { take: 3 }),
    });
  }

  async findOne(keycloakId: string, id: string) {
    const user = await agendaOwner(this.prisma, keycloakId);
    const event = await this.prisma.event.findUnique({
      where: { id, userId: user.id },
      include: { category: true },
    });
    if (!event) throw new NotFoundException('Compromisso não encontrado.');
    return event;
  }

  async create(
    keycloakId: string,
    dto: CreateEventDto,
    transaction?: Prisma.TransactionClient,
    origin: Origin = Origin.MANUAL,
  ) {
    const startsAt = readInstant(dto.startsAt);
    const endsAt = readInstant(dto.endsAt);
    validateInterval(startsAt, endsAt);
    const save = async (db: Prisma.TransactionClient) => {
      const user = await agendaOwner(db, keycloakId);
      await lockActivityOwner(db, user.id);
      await this.validateCategory(db, user.id, dto.categoryId);
      if (dto.allDay) this.validateAllDay(startsAt, endsAt, user.timezone);
      const item = await db.event.create({
        data: {
          userId: user.id,
          origin,
          startsAt,
          endsAt,
          title: dto.title,
          description: dto.description,
          location: dto.location,
          allDay: dto.allDay,
          categoryId: dto.categoryId,
        },
        include: { category: true },
      });
      return transaction
        ? { ...item, warnings: [] }
        : {
            ...item,
            warnings: await this.calendar.warningsForItem(
              keycloakId,
              item,
              'event',
              user.timezone,
              db,
              user.preferences?.dailyAvailabilityMinutes ?? null,
            ),
          };
    };
    return transaction ? save(transaction) : this.prisma.$transaction(save);
  }

  async update(
    keycloakId: string,
    id: string,
    dto: UpdateEventDto,
    transaction?: Prisma.TransactionClient,
  ) {
    const save = async (db: Prisma.TransactionClient) => {
      const {
        id: userId,
        timezone,
        preferences,
      } = await agendaOwner(db, keycloakId);
      await lockActivityOwner(db, userId);
      const current = await db.event.findUnique({ where: { id, userId } });
      if (!current) throw new NotFoundException('Compromisso não encontrado.');
      if (!transaction && dto.revision === undefined)
        throw new BadRequestException('Informe a revisão do item.');
      assertRevision(current.revision, dto.revision);
      await this.validateCategory(db, userId, dto.categoryId);
      const startsAt =
        dto.startsAt === undefined
          ? current.startsAt
          : readInstant(dto.startsAt);
      const endsAt =
        dto.endsAt === undefined ? current.endsAt : readInstant(dto.endsAt);
      validateInterval(startsAt, endsAt);
      const changedTime =
        startsAt.getTime() !== current.startsAt.getTime() ||
        endsAt.getTime() !== current.endsAt.getTime();
      if (
        (dto.allDay ?? current.allDay) &&
        (changedTime || (dto.allDay === true && !current.allDay))
      ) {
        this.validateAllDay(startsAt, endsAt, timezone);
      }
      const item = await db.event
        .update({
          where: { id, userId, revision: current.revision },
          data: {
            startsAt,
            endsAt,
            revision: { increment: 1 },
            title: dto.title,
            description: dto.description,
            location: dto.location,
            allDay: dto.allDay,
            categoryId: dto.categoryId,
          },
          include: { category: true },
        })
        .catch(rethrowAgendaWrite);
      return transaction
        ? { ...item, warnings: [] }
        : {
            ...item,
            warnings: await this.calendar.warningsForItem(
              keycloakId,
              item,
              'event',
              timezone,
              db,
              preferences?.dailyAvailabilityMinutes ?? null,
            ),
          };
    };
    return transaction ? save(transaction) : this.prisma.$transaction(save);
  }

  async remove(keycloakId: string, id: string, revision?: number) {
    const { id: userId } = await agendaOwner(this.prisma, keycloakId);
    const { count } = await this.prisma.event.deleteMany({
      where: { id, userId, revision },
    });
    if (count) return { success: true };
    if (
      revision !== undefined &&
      (await this.prisma.event.count({ where: { id, userId } }))
    ) {
      throw revisionConflict();
    }
    throw new NotFoundException('Compromisso não encontrado.');
  }
}
