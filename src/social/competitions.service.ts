import type { HistoryPageDto } from '../shared/dtos/history-page.dto.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  type CompetitionMetric,
  type CompetitionStakeTarget,
  type CompetitionStakeType,
  type Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { publicUser, SocialAccessService } from './social-access.service.js';

type Rule = {
  metric: CompetitionMetric;
  pointsPerUnit: number;
  dailyCap?: number;
};
type Stake = {
  type: CompetitionStakeType;
  target: CompetitionStakeTarget;
  description: string;
};
export type CompetitionInput = {
  groupId: string;
  name: string;
  description?: string;
  startsAt: string;
  endsAt: string;
  targetScore?: number;
  rules: Rule[];
  stakes?: Stake[];
};
const basic = {
  id: true,
  name: true,
  description: true,
  startsAt: true,
  endsAt: true,
  status: true,
  targetScore: true,
  group: { select: { id: true, name: true } },
} satisfies Prisma.CompetitionSelect;

function phase(
  row: { status: string; startsAt: Date; endsAt: Date },
  now: Date,
) {
  if (['CANCELLED', 'DRAFT', 'FINISHED'].includes(row.status))
    return row.status;
  return row.endsAt <= now
    ? 'FINISHED'
    : row.startsAt <= now
      ? 'ACTIVE'
      : 'OPEN';
}

@Injectable()
export class CompetitionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: SocialAccessService,
  ) {}

  async list(userId: string, { after, limit = 50 }: HistoryPageDto = {}) {
    const now = new Date();
    const where: Prisma.CompetitionWhereInput = {
      status: { not: 'DRAFT' },
      OR: [
        {
          group: {
            archivedAt: null,
            members: { some: { userId, leftAt: null } },
          },
        },
        {
          endsAt: { lte: now },
          OR: [
            { participants: { some: { userId } } },
            {
              group: {
                archivedAt: { not: null },
                members: { some: { userId, leftAt: null } },
              },
            },
          ],
        },
      ],
    };
    if (
      after &&
      !(await this.prisma.competition.findFirst({
        where: { ...where, id: after },
        select: { id: true },
      }))
    ) {
      throw new NotFoundException('Página indisponível.');
    }
    const rows = await this.prisma.competition.findMany({
      where,
      take: limit,
      ...(after && { cursor: { id: after }, skip: 1 }),
      select: basic,
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => ({ ...row, status: phase(row, now) }));
  }

  create(userId: string, input: CompetitionInput) {
    const { rules, stakes, startsAt, endsAt, ...data } = input;
    const start = new Date(startsAt);
    const end = new Date(endsAt);
    if (end <= start || end <= new Date()) {
      throw new BadRequestException(
        'O fim deve ser futuro e posterior ao início.',
      );
    }
    if (new Set(rules.map((rule) => rule.metric)).size !== rules.length) {
      throw new BadRequestException('Selecione cada critério apenas uma vez.');
    }
    if (
      stakes?.some((stake) => stake.target === 'BELOW_TARGET') &&
      !data.targetScore
    ) {
      throw new BadRequestException(
        'Defina uma meta de pontos para usar esse critério de premiação ou prenda.',
      );
    }
    return this.access.transaction(async (tx) => {
      await this.access.manage(tx, userId, data.groupId);
      return tx.competition.create({
        data: {
          ...data,
          startsAt: start,
          endsAt: end,
          status: 'OPEN',
          scoringVersion: 1,
          rules: { create: rules },
          stakes: { create: stakes ?? [] },
        },
        select: { id: true },
      });
    });
  }

  participate(userId: string, id: string) {
    return this.access.transaction(async (tx) => {
      const competition = await tx.competition.findUnique({
        where: { id },
        select: { groupId: true, endsAt: true, status: true },
      });
      if (!competition) throw new NotFoundException('Competição indisponível.');
      await this.access.member(tx, userId, competition.groupId);
      if (
        competition.endsAt <= new Date() ||
        !['OPEN', 'ACTIVE'].includes(competition.status)
      ) {
        throw new ConflictException('As inscrições estão encerradas.');
      }
      return tx.competitionParticipant.upsert({
        where: { competitionId_userId: { competitionId: id, userId } },
        create: { competitionId: id, userId },
        update: {},
        select: { id: true },
      });
    });
  }

  checkIn(userId: string, id: string) {
    return this.access.transaction(async (tx) => {
      await this.lockCompetition(tx, id);
      const competition = await tx.competition.findUnique({
        where: { id },
        include: {
          rules: { where: { metric: 'CHECK_INS' } },
        },
      });
      if (!competition) throw new NotFoundException('Competição indisponível.');
      await this.access.member(tx, userId, competition.groupId);
      const now = new Date();
      const rule = competition.rules[0];
      if (phase(competition, now) !== 'ACTIVE' || !rule)
        throw new ConflictException('Check-in indisponível.');
      const participant = await tx.competitionParticipant.findUnique({
        where: {
          competitionId_userId: { competitionId: id, userId },
          withdrawnAt: null,
        },
      });
      if (!participant)
        throw new ConflictException('Aceite as regras para participar.');
      const sourceKey = `check-in:${now.toISOString().slice(0, 10)}`;
      return tx.competitionScoreLog.upsert({
        where: {
          participantId_ruleId_sourceKey: {
            participantId: participant.id,
            ruleId: rule.id,
            sourceKey,
          },
        },
        create: {
          participantId: participant.id,
          ruleId: rule.id,
          sourceKey,
          units: 1,
          points: rule.pointsPerUnit,
          occurredAt: now,
        },
        update: {},
        select: { id: true },
      });
    });
  }

  detail(userId: string, id: string) {
    return this.access.transaction((tx) => this.readRanking(tx, userId, id));
  }

  finalize(userId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCompetition(tx, id);
      return this.readRanking(tx, userId, id, true);
    });
  }

  private async lockCompetition(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT id FROM "Competition" WHERE id = ${id} FOR NO KEY UPDATE`;
  }

  private async readRanking(
    tx: Prisma.TransactionClient,
    userId: string,
    id: string,
    finalize = false,
  ) {
    const row = await tx.competition.findUnique({
      where: { id },
      select: {
        ...basic,
        finishedAt: true,
        scoringVersion: true,
        rules: {
          select: { metric: true, pointsPerUnit: true, dailyCap: true },
        },
        stakes: {
          select: { id: true, type: true, target: true, description: true },
        },
        participants: {
          where: { withdrawnAt: null },
          select: {
            id: true,
            user: { select: publicUser },
            acceptedAt: true,
            finalScore: true,
            finalRank: true,
            scores: {
              where: { rule: { metric: 'CHECK_INS' } },
              select: { occurredAt: true },
            },
          },
        },
      },
    });
    if (!row || row.status === 'DRAFT')
      throw new NotFoundException('Competição indisponível.');
    const now = new Date();
    const status = phase(row, now);
    const mine = row.participants.find((member) => member.user.id === userId);
    if (row.endsAt <= now) {
      if (
        !mine &&
        !(await tx.groupMember.findUnique({
          where: {
            groupId_userId: { groupId: row.group.id, userId },
            leftAt: null,
          },
          select: { id: true },
        }))
      )
        throw new NotFoundException('Competição indisponível.');
    } else {
      await this.access.member(tx, userId, row.group.id);
    }

    const { participants, finishedAt, scoringVersion, ...competition } = row;
    const frozen =
      status === 'FINISHED' &&
      finishedAt !== null &&
      participants.every(
        (member) => member.finalRank !== null && member.finalScore !== null,
      );
    const ranking = frozen
      ? participants
          .map((member) => ({
            id: member.id,
            user: member.user,
            score: member.finalScore!,
            rank: member.finalRank!,
            breakdown: [],
          }))
          .sort((a, b) => a.rank - b.rank || a.user.id.localeCompare(b.user.id))
      : await this.rank(tx, row, now);

    if (finalize && status !== 'FINISHED')
      throw new ConflictException('A competição ainda não terminou.');
    if (finalize && scoringVersion !== 1 && !frozen) {
      throw new ConflictException('O resultado legado precisa de revisão.');
    }
    if (finalize && !frozen) {
      for (const result of ranking) {
        await tx.competitionParticipant.update({
          where: { id: result.id },
          data: { finalScore: result.score, finalRank: result.rank },
        });
      }
      await tx.competition.update({
        where: { id },
        data: { status: 'FINISHED', finishedAt: row.endsAt },
      });
    }

    return {
      ...competition,
      status,
      participating: Boolean(mine),
      provisionalLegacy:
        scoringVersion === 0 && status === 'FINISHED' && !frozen,
      canFinalize: scoringVersion === 1 && status === 'FINISHED' && !frozen,
      checkedInToday:
        mine?.scores.some(
          (score) =>
            score.occurredAt.toISOString().slice(0, 10) ===
            now.toISOString().slice(0, 10),
        ) ?? false,
      ranking: ranking.map(({ user, score, rank, breakdown }) => ({
        user,
        score,
        rank,
        ...(user.id === userId && { breakdown }),
      })),
      ownUserId: userId,
    };
  }

  private async rank(
    tx: Prisma.TransactionClient,
    row: {
      startsAt: Date;
      endsAt: Date;
      scoringVersion: number;
      rules: {
        metric: CompetitionMetric;
        pointsPerUnit: number;
        dailyCap: number | null;
      }[];
      participants: {
        id: string;
        user: {
          id: string;
          name: string;
          username: string;
          avatarUrl: string | null;
        };
        acceptedAt: Date;
        scores: { occurredAt: Date }[];
      }[];
    },
    now: Date,
  ) {
    const identities = row.participants.map((member) => member.user.id);
    const end = new Date(Math.min(now.getTime() + 1, row.endsAt.getTime()));
    const window = { gte: row.startsAt, lt: end };
    const owners = { in: identities };
    const metrics = new Set(row.rules.map((rule) => rule.metric));
    const active = metrics.has('ACTIVE_DAYS');
    const historical = row.scoringVersion === 0;
    const needed = (metric: CompetitionMetric) => active || metrics.has(metric);
    const [tasks, habits, focus, goals, xp] = await Promise.all([
      historical && needed('TASKS')
        ? tx.task.findMany({
            where: { userId: owners, status: 'COMPLETED', completedAt: window },
            select: { userId: true, completedAt: true },
          })
        : [],
      historical && needed('HABITS')
        ? tx.habitLog.findMany({
            where: { habit: { userId: owners }, completedAt: window },
            select: { habit: { select: { userId: true } }, completedAt: true },
          })
        : [],
      historical && needed('FOCUS_MINUTES')
        ? tx.focusSession.findMany({
            where: {
              userId: owners,
              phase: 'FOCUS',
              status: 'COMPLETED',
              endedAt: window,
            },
            select: { userId: true, endedAt: true, elapsedSeconds: true },
          })
        : [],
      historical && needed('GOALS')
        ? tx.goal.findMany({
            where: { userId: owners, completedAt: window },
            select: { userId: true, completedAt: true },
          })
        : [],
      historical && metrics.has('XP')
        ? tx.experienceLog.findMany({
            where: { userId: owners, points: { gt: 0 }, occurredAt: window },
            select: { userId: true, occurredAt: true, points: true },
          })
        : [],
    ]);
    const byUser = new Map(
      row.participants.map((member) => [
        member.user.id,
        {
          acceptedAt: member.acceptedAt,
          metrics: new Map<CompetitionMetric, Map<string, number>>(),
        },
      ]),
    );
    const add = (
      userId: string,
      metric: CompetitionMetric,
      date: Date | null,
      units: number,
      uniqueDay = false,
    ) => {
      const user = byUser.get(userId);
      if (
        !user ||
        !date ||
        date < user.acceptedAt ||
        date < row.startsAt ||
        date >= end
      )
        return;
      const day = date.toISOString().slice(0, 10);
      const bucket = user.metrics.get(metric) ?? new Map<string, number>();
      bucket.set(day, uniqueDay ? units : (bucket.get(day) ?? 0) + units);
      user.metrics.set(metric, bucket);
    };
    const activity = (
      userId: string,
      metric: CompetitionMetric,
      date: Date | null,
      units = 1,
    ) => {
      add(userId, metric, date, units);
      if (active) add(userId, 'ACTIVE_DAYS', date, 1, true);
    };
    for (const task of tasks) activity(task.userId, 'TASKS', task.completedAt);
    for (const habit of habits)
      activity(habit.habit.userId, 'HABITS', habit.completedAt);
    for (const session of focus)
      activity(
        session.userId,
        'FOCUS_MINUTES',
        session.endedAt,
        session.elapsedSeconds,
      );
    for (const goal of goals) activity(goal.userId, 'GOALS', goal.completedAt);
    for (const log of xp) add(log.userId, 'XP', log.occurredAt, log.points);
    if (!historical) {
      const participants = new Map(
        row.participants.map((member) => [member.id, member.user.id]),
      );
      const contributions = await tx.competitionContribution.findMany({
        where: {
          participantId: { in: [...participants.keys()] },
          active: true,
        },
      });
      for (const contribution of contributions) {
        const userId = participants.get(contribution.participantId)!;
        if (contribution.metric === 'XP')
          add(userId, 'XP', contribution.occurredAt, contribution.units);
        else
          activity(
            userId,
            contribution.metric,
            contribution.occurredAt,
            contribution.units,
          );
      }
    }
    for (const member of row.participants)
      for (const score of member.scores)
        add(member.user.id, 'CHECK_INS', score.occurredAt, 1, true);

    const ranking = row.participants
      .map((member) => {
        const user = byUser.get(member.user.id)!;
        const breakdown = row.rules.map(
          ({ metric, pointsPerUnit, dailyCap }) => {
            const units = [
              ...(user.metrics.get(metric)?.values() ?? []),
            ].reduce((total, raw) => {
              const value =
                metric === 'FOCUS_MINUTES' ? Math.floor(raw / 60) : raw;
              return (
                total + (dailyCap === null ? value : Math.min(value, dailyCap))
              );
            }, 0);
            return {
              metric,
              units,
              points: Math.min(units * pointsPerUnit, 2_147_483_647),
            };
          },
        );
        return {
          id: member.id,
          user: member.user,
          breakdown,
          score: Math.min(
            breakdown.reduce((total, rule) => total + rule.points, 0),
            2_147_483_647,
          ),
          rank: 0,
        };
      })
      .sort((a, b) => b.score - a.score || a.user.id.localeCompare(b.user.id));
    ranking.forEach((item, index) => {
      item.rank =
        index > 0 && ranking[index - 1].score === item.score
          ? ranking[index - 1].rank
          : index + 1;
    });
    return ranking;
  }
}
