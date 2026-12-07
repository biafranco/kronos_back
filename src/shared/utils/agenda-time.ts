import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DateTime } from 'luxon';

export const civilDatePattern = /^\d{4}-\d{2}-\d{2}$/;
export const instantPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export function readInstant(value: string): Date {
  const parsed = DateTime.fromISO(value, { setZone: true });
  if (!instantPattern.test(value) || !parsed.isValid) {
    throw new BadRequestException(
      'Informe um instante ISO com fuso explícito.',
    );
  }
  return parsed.toJSDate();
}

export function validateInterval(start: Date, end: Date) {
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    end <= start
  ) {
    throw new BadRequestException('O término deve ser posterior ao início.');
  }
}

export function agendaWindow(from: string, to: string, zone: string) {
  const first = DateTime.fromISO(from, { zone }).startOf('day');
  const last = DateTime.fromISO(to, { zone }).startOf('day');
  if (
    !civilDatePattern.test(from) ||
    !civilDatePattern.test(to) ||
    first.toISODate() !== from ||
    last.toISODate() !== to ||
    last < first ||
    DateTime.fromISO(to, { zone: 'utc' }).diff(
      DateTime.fromISO(from, { zone: 'utc' }),
      'days',
    ).days > 62
  ) {
    throw new BadRequestException('Período inválido. Consulte até 63 dias.');
  }
  return { from: first, until: last.plus({ days: 1 }).startOf('day') };
}

export function overlappingPeriod(startsAt: Date, endsAt: Date) {
  return { startsAt: { lt: endsAt }, endsAt: { gt: startsAt } };
}

export function civilDaysForInterval(
  startsAt: Date,
  endsAt: Date,
  zone: string,
) {
  validateInterval(startsAt, endsAt);
  return {
    from: DateTime.fromJSDate(startsAt, { zone }).toISODate()!,
    to: DateTime.fromJSDate(endsAt, { zone })
      .minus({ milliseconds: 1 })
      .toISODate()!,
  };
}

export function durationMinutes(start: Date, end: Date) {
  return Math.round((end.getTime() - start.getTime()) / 60000);
}

export async function agendaOwner(
  db: Prisma.TransactionClient,
  keycloakId: string,
) {
  const owner = await db.user.findUnique({
    where: { keycloakId },
    select: {
      id: true,
      timezone: true,
      preferences: {
        select: {
          dailyWorkloadLimitMinutes: true,
          dailyAvailabilityMinutes: true,
        },
      },
    },
  });
  if (!owner) throw new NotFoundException('Conta não encontrada.');
  return owner;
}

export function assertRevision(actual: number, expected?: number) {
  if (expected !== undefined && actual !== expected) throw revisionConflict();
}

export function revisionConflict() {
  return new ConflictException({
    code: 'STALE_AGENDA_ITEM',
    message: 'O item mudou. Atualize a agenda antes de tentar novamente.',
  });
}

export function rethrowAgendaWrite(error: unknown): never {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2025'
  )
    throw revisionConflict();
  throw error;
}

export function endOfCivilDay(day: DateTime) {
  return day.plus({ days: 1 }).startOf('day').minus({ milliseconds: 1 });
}

export function readDeadline(value: string, zone: string) {
  if (!civilDatePattern.test(value)) return readInstant(value);
  const { from } = agendaWindow(value, value, zone);
  return endOfCivilDay(from).toJSDate();
}
