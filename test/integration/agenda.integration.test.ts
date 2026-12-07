import { UnauthorizedException } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { Prisma } from '@prisma/client';
import { DateTime } from 'luxon';
import { AppModule } from '../../src/app.module.js';
import { AuthService } from '../../src/auth/auth.service.js';
import { AIActionService } from '../../src/ai/services/ai-action.service.js';
import { CalendarService } from '../../src/calendar/calendar.service.js';
import { readCalendarSources } from '../../src/calendar/calendar-sources.js';
import { configureHttp } from '../../src/configure-http.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { agendaWindow } from '../../src/shared/utils/agenda-time.js';
import { integrationFixtures } from './fixtures.js';

const fx = integrationFixtures();
const instant = (value: string) => new Date(value);

async function withAgenda(
  run: (fixture: Awaited<ReturnType<typeof setup>>) => Promise<void>,
) {
  const fixture = await setup();
  try {
    await run(fixture);
  } finally {
    await fixture.app.close();
  }
}

async function setup() {
  const [owner, other] = await Promise.all([fx.user(), fx.user()]);
  await fx.db.user.update({
    where: { id: owner.id },
    data: { timezone: 'America/New_York' },
  });
  await fx.db.userPreferences.create({
    data: { userId: owner.id, aiEnabled: true, dailyWorkloadLimitMinutes: 90 },
  });
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService)
    .useValue(fx.db)
    .overrideProvider(AuthService)
    .useValue({
      validateToken(token: string) {
        if (![owner.keycloakId, other.keycloakId].includes(token))
          throw new UnauthorizedException();
        return { sub: token };
      },
    })
    .compile();
  const app = module.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter(),
    { rawBody: true },
  );
  configureHttp(app);
  await app.init();
  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    payload?: object,
    subject = owner.keycloakId,
  ) =>
    app.inject({
      method,
      url: '/api' + path,
      payload,
      headers: { Authorization: 'Bearer ' + subject },
    });
  return {
    app,
    owner,
    other,
    call,
    actions: app.get(AIActionService),
    calendar: app.get(CalendarService),
  };
}

it('projects all sources by local day and keeps month, week and day projections equivalent', async () => {
  await withAgenda(async ({ owner, other, call }) => {
    const userId = owner.id;
    const date = '2024-02-29';
    const dueAt = instant('2024-03-01T04:59:59.999Z');
    const [task, goal, foreign, habit, allDay, overnight, longEvent] =
      await Promise.all([
        fx.db.task.create({
          data: {
            userId,
            title: 'Deadline',
            dueAt,
            estimatedMinutes: 80,
            origin: 'AI',
          },
        }),
        fx.db.goal.create({ data: { userId, title: 'Goal', dueAt } }),
        fx.db.event.create({
          data: {
            userId: other.id,
            title: 'Other',
            startsAt: instant('2024-02-29T07:00Z'),
            endsAt: instant('2024-02-29T08:00Z'),
          },
        }),
        fx.db.habit.create({
          data: {
            userId,
            name: 'Recurs',
            weekdays: [4],
            startDate: instant(date),
            endDate: instant(date),
            schedules: { create: { minuteOfDay: 1380, durationMinutes: 120 } },
            logs: { create: { date: instant(date), completedAt: dueAt } },
          },
        }),
        fx.db.event.create({
          data: {
            title: 'All day',
            userId,
            allDay: true,
            startsAt: instant('2024-02-29T05:00Z'),
            endsAt: instant('2024-03-01T05:00Z'),
          },
        }),
        fx.db.event.create({
          data: {
            title: 'Overnight',
            userId,
            startsAt: instant('2024-03-01T04:30Z'),
            endsAt: instant('2024-03-01T06:00Z'),
          },
        }),
        fx.db.event.create({
          data: {
            title: 'Long',
            userId,
            startsAt: instant('2024-02-28T05:00Z'),
            endsAt: instant('2024-03-02T05:00Z'),
          },
        }),
      ]);
    const archived = await fx.db.task.create({
      data: { userId, title: 'Archived', dueAt, archivedAt: dueAt },
    });
    const [block] = await Promise.all([
      fx.db.calendarEntry.create({
        data: {
          userId,
          taskId: task.id,
          startsAt: instant('2024-03-01T03:00Z'),
          endsAt: instant('2024-03-01T04:00Z'),
          origin: 'WHATSAPP',
        },
      }),
      fx.db.calendarEntry.create({
        data: {
          userId,
          taskId: archived.id,
          startsAt: instant('2024-02-29T22:00Z'),
          endsAt: instant('2024-02-29T23:00Z'),
        },
      }),
    ]);
    const day = await call('GET', '/calendar?from=' + date + '&to=' + date);
    expect(day.statusCode).toBe(200);
    const projection = day.json().days[0];
    expect(projection.items.map((item: { id: string }) => item.id)).toEqual([
      'event:' + allDay.id,
      'event:' + longEvent.id,
      'entry:' + block.id,
      expect.stringMatching(new RegExp('^habit:' + habit.id)),
      'event:' + overnight.id,
      'goal:' + goal.id,
      'task:' + task.id,
    ]);
    expect(projection).toMatchObject({
      scheduledMinutes: 1590,
      overloaded: true,
      hasConflicts: true,
    });
    expect(
      projection.items.find(
        (item: { entityId: string }) => item.entityId === habit.id,
      ),
    ).toMatchObject({ completed: true });
    expect(
      projection.items.find(
        (item: { id: string }) => item.id === 'entry:' + block.id,
      ),
    ).toMatchObject({ origin: 'WHATSAPP', revision: 0 });
    expect(day.body).not.toContain(foreign.id);
    expect(day.body).not.toContain(archived.id);
    const week = (
      await call('GET', '/calendar?from=2024-02-25&to=2024-03-02')
    ).json().days;
    const month = (
      await call('GET', '/calendar?from=2024-02-01&to=2024-02-29')
    ).json().days;
    expect(week).toHaveLength(7);
    expect(month).toHaveLength(29);
    expect(week[4]).toEqual(projection);
    expect(month[28]).toEqual(projection);
    expect(
      week[5].items.map((item: { entityId: string }) => item.entityId),
    ).not.toContain(allDay.id);
    expect(
      (await call('GET', '/calendar?from=2024-12-31&to=2025-01-01')).json()
        .days,
    ).toHaveLength(2);
    expect(
      (await call('GET', '/calendar?from=2024-01-01&to=2024-03-03')).json()
        .days,
    ).toHaveLength(63);
    for (const query of [
      'from=2024-01-01&to=2024-03-04',
      'from=2023-02-29&to=2023-03-02',
      'from=2024-02-29&to=2024-02-28',
    ]) {
      expect((await call('GET', '/calendar?' + query)).statusCode).toBe(400);
    }
  });
});

it('validates Event contracts, returns shared warnings and rejects stale concurrent writes', async () => {
  await withAgenda(async ({ owner, other, call }) => {
    const payload = {
      title: 'Appointment',
      startsAt: '2024-03-10T09:00:00-04:00',
      endsAt: '2024-03-10T10:00:00-04:00',
    };
    const foreignCategory = await fx.db.category.create({
      data: { userId: other.id, name: 'Private' },
    });
    const create = (data: object) =>
      call('POST', '/events', { ...payload, ...data });
    for (const data of [
      { startsAt: '2024-03-10T09:00:00' },
      { endsAt: payload.startsAt },
      { title: null },
      { unexpected: true },
      { allDay: true },
      { startsAt: '2024-02-30T09:00:00-04:00' },
    ])
      expect((await create(data)).statusCode).toBe(400);
    expect((await create({ categoryId: foreignCategory.id })).statusCode).toBe(
      404,
    );
    const allDay = await create({
      allDay: true,
      startsAt: '2024-03-10T05:00:00Z',
      endsAt: '2024-03-11T04:00:00Z',
    });
    expect(allDay.statusCode).toBe(201);
    const first = (await create({})).json();
    const adjacent = await create({
      startsAt: payload.endsAt,
      endsAt: '2024-03-10T11:00:00-04:00',
    });
    expect(adjacent.statusCode).toBe(201);
    expect(adjacent.json().warnings).toEqual([
      'A agenda ultrapassa a capacidade diária em 10/03/2024.',
    ]);
    const overlap = await create({ startsAt: '2024-03-10T09:30:00-04:00' });
    expect(overlap.json().warnings).toHaveLength(2);
    const path = '/events/' + first.id;
    expect((await call('GET', path)).json()).toMatchObject({
      revision: 0,
      origin: 'MANUAL',
    });
    expect(
      (await call('GET', path, undefined, other.keycloakId)).statusCode,
    ).toBe(404);
    expect(
      (await call('PATCH', path, { title: 'Unversioned' })).statusCode,
    ).toBe(400);
    const results = await Promise.all([
      call('PATCH', path, {
        revision: 0,
        startsAt: '2024-03-10T09:05:00-04:00',
      }),
      call('PATCH', path, { revision: 0, endsAt: '2024-03-10T10:05:00-04:00' }),
    ]);
    expect(
      results.map((result) => result.statusCode).sort((a, b) => a - b),
    ).toEqual([200, 409]);
    expect(
      results.find((result) => result.statusCode === 409)?.json(),
    ).toMatchObject({ code: 'STALE_AGENDA_ITEM' });
    expect((await call('DELETE', path + '?revision=0')).statusCode).toBe(409);
    expect((await call('DELETE', path + '?revision=1')).statusCode).toBe(200);
    expect((await call('GET', path)).statusCode).toBe(404);
    const listed = await call('GET', '/events?from=2024-03-10&to=2024-03-10');
    expect(listed.json()).toHaveLength(3);
    expect(
      (await call('GET', '/events?from=2024-03-11&to=2024-03-11')).json(),
    ).toEqual([]);
    expect((await call('GET', '/events?from=2024-03-10')).statusCode).toBe(400);
    await fx.db.user.update({
      where: { id: owner.id },
      data: { timezone: 'America/Los_Angeles' },
    });
    const changed = await call(
      'GET',
      '/calendar?from=2024-03-09&to=2024-03-09',
    );
    expect(changed.json().days[0].items).toEqual([
      expect.objectContaining({ entityId: allDay.json().id }),
    ]);
  });
});

it('deduplicates concurrent block creation, validates references and prevents stale block edits', async () => {
  await withAgenda(async ({ owner, other, call }) => {
    const [task, foreign] = await Promise.all([
      fx.task(owner.id),
      fx.task(other.id),
    ]);
    const base = {
      startsAt: '2024-11-03T05:00:00Z',
      endsAt: '2024-11-03T06:00:00Z',
    };
    const path = '/calendar/entries';
    const add = (data: object) => call('POST', path, { ...base, ...data });
    expect((await add({})).statusCode).toBe(400);
    expect(
      (await add({ taskId: task.id, habitId: foreign.id })).statusCode,
    ).toBe(400);
    expect((await add({ taskId: foreign.id })).statusCode).toBe(404);
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => add({ taskId: task.id })),
    );
    expect(responses.map((result) => result.statusCode)).toEqual([
      201, 201, 201, 201,
    ]);
    const ids = responses.map((result) => result.json().id);
    expect(new Set(ids).size).toBe(1);
    const itemPath = path + '/' + ids[0];
    const updates = await Promise.all([
      call('PATCH', itemPath, { revision: 0, endsAt: '2024-11-03T06:30:00Z' }),
      call('PATCH', itemPath, { revision: 0, endsAt: '2024-11-03T07:30:00Z' }),
    ]);
    expect(
      updates.map((result) => result.statusCode).sort((a, b) => a - b),
    ).toEqual([200, 409]);
    await fx.db.task.update({
      where: { id: task.id },
      data: { archivedAt: new Date() },
    });
    expect((await add({ taskId: task.id })).statusCode).toBe(404);
    expect(
      (await call('PATCH', itemPath, { revision: 1, ...base })).statusCode,
    ).toBe(404);
    expect(
      (await call('DELETE', itemPath, undefined, other.keycloakId)).statusCode,
    ).toBe(404);
    expect((await call('DELETE', itemPath + '?revision=1')).statusCode).toBe(
      200,
    );
  });
});

it('tests bounded habit history against one year of synthetic logs and expands DST days', async () => {
  await withAgenda(async ({ owner, call }) => {
    const habit = await fx.db.habit.create({
      data: {
        userId: owner.id,
        name: 'DST',
        startDate: instant('2024-01-01'),
        weekdays: [0],
        schedules: {
          create: [
            { minuteOfDay: 90, durationMinutes: 60 },
            { minuteOfDay: 150, durationMinutes: 60 },
          ],
        },
      },
    });
    await fx.db.habitLog.createMany({
      data: Array.from({ length: 366 }, (_, index) => {
        const date = new Date(Date.UTC(2024, 0, index + 1));
        return { habitId: habit.id, date, completedAt: date };
      }),
    });
    const zone = 'America/New_York';
    const window = agendaWindow('2024-03-10', '2024-03-10', zone);
    expect(await fx.db.habitLog.count({ where: { habitId: habit.id } })).toBe(
      366,
    );
    const sources = await readCalendarSources(
      fx.db,
      owner.id,
      window.from,
      window.until,
      '2024-03-10',
    );
    expect(sources.habits[0].logs).toHaveLength(3);
    const spring = (
      await call('GET', '/calendar?from=2024-03-10&to=2024-03-10')
    ).json().days[0];
    const autumn = (
      await call('GET', '/calendar?from=2024-11-03&to=2024-11-03')
    ).json().days[0];
    expect(
      spring.items.map((item: { startsAt: string }) => item.startsAt),
    ).toEqual(['2024-03-10T06:30:00.000Z', '2024-03-10T07:30:00.000Z']);
    expect(
      autumn.items.map((item: { startsAt: string }) => item.startsAt),
    ).toEqual(['2024-11-03T05:30:00.000Z', '2024-11-03T07:30:00.000Z']);
    expect(spring).toMatchObject({
      scheduledMinutes: 120,
      hasConflicts: false,
      overloaded: true,
    });
    expect(autumn.items[0]).toMatchObject({
      completed: true,
      occurrenceDate: '2024-11-03',
    });
  });
});

it('uses the same warnings from web, in-app explicit creation and WhatsApp and preserves origins', async () => {
  await withAgenda(async ({ owner, call, actions }) => {
    const startsAt = '2035-01-02T10:00:00-05:00';
    const endsAt = '2035-01-02T11:00:00-05:00';
    const dto = { title: 'Equivalent appointment', startsAt, endsAt };
    const user = { ...owner, timezone: 'America/New_York' };
    await call('POST', '/events', dto);
    const web = (await call('POST', '/events', dto)).json();
    const assistant = await fx.db.$transaction((tx) =>
      actions.createExplicit(
        tx,
        owner.keycloakId,
        user,
        { kind: 'event', ...dto },
        'MANUAL',
      ),
    );
    const whatsapp = await fx.db.$transaction((tx) =>
      actions.createExplicit(
        tx,
        owner.keycloakId,
        user,
        { kind: 'event', ...dto },
        'WHATSAPP',
      ),
    );
    expect(web.warnings).toHaveLength(2);
    expect(assistant).toEqual(web.warnings);
    expect(whatsapp).toEqual(web.warnings);
    const rows = await fx.db.event.findMany({
      where: { userId: owner.id },
      orderBy: [{ origin: 'asc' }, { id: 'asc' }],
    });
    expect(rows.map(({ origin }) => origin)).toEqual([
      'MANUAL',
      'MANUAL',
      'MANUAL',
      'WHATSAPP',
    ]);
    expect(
      rows.every(
        (event) =>
          event.startsAt.getTime() === Date.parse(startsAt) &&
          event.endsAt.getTime() === Date.parse(endsAt),
      ),
    ).toBe(true);
  });
});

it('confirms plans, rolls back partial failures and rejects a stale reschedule even after restoring the original time', async () => {
  await withAgenda(async ({ owner, other, actions, call }) => {
    const [task, foreign] = await Promise.all([
      fx.task(owner.id),
      fx.task(other.id),
    ]);
    const day = DateTime.now()
      .setZone('America/New_York')
      .plus({ days: 5 })
      .startOf('day');
    const block = (days: number, taskId = task.id) => ({
      taskId,
      startsAt: day.plus({ days, hours: 10 }).toISO()!,
      endsAt: day.plus({ days, hours: 12 }).toISO()!,
    });
    const suggestion = (
      type: 'DAILY_PLAN' | 'WEEKLY_PLAN' | 'RESCHEDULE',
      payload: Prisma.InputJsonObject,
      evidence?: Prisma.InputJsonObject,
    ) =>
      fx.db.aISuggestion.create({
        data: {
          userId: owner.id,
          type,
          payload,
          evidence,
          title: 'Fixture',
          reason: 'Fixture',
        },
      });
    const daily = await suggestion('DAILY_PLAN', { blocks: [block(0)] });
    const confirmations = await Promise.all(
      Array.from({ length: 2 }, () =>
        actions.resolve(owner.keycloakId, daily.id, 'ACCEPTED'),
      ),
    );
    expect(confirmations).toEqual([
      expect.objectContaining({ status: 'ACCEPTED' }),
      expect.objectContaining({ status: 'ACCEPTED' }),
    ]);
    const entry = await fx.db.calendarEntry.findFirstOrThrow({
      where: { userId: owner.id },
    });
    expect(entry.origin).toBe('AI');
    expect(
      await fx.db.calendarEntry.count({ where: { userId: owner.id } }),
    ).toBe(1);
    const failed = await suggestion('WEEKLY_PLAN', {
      blocks: [block(1), block(2, foreign.id)],
    });
    await expect(
      actions.resolve(owner.keycloakId, failed.id, 'ACCEPTED'),
    ).rejects.toMatchObject({ status: 404 });
    expect(
      await fx.db.calendarEntry.count({ where: { userId: owner.id } }),
    ).toBe(1);
    expect(
      await fx.db.aISuggestion.findUnique({ where: { id: failed.id } }),
    ).toMatchObject({ status: 'PENDING' });
    const weekly = await suggestion('WEEKLY_PLAN', {
      blocks: [block(1), block(2)],
    });
    await expect(
      actions.resolve(owner.keycloakId, weekly.id, 'ACCEPTED'),
    ).resolves.toMatchObject({ status: 'ACCEPTED' });
    const originalPeriod = {
      startsAt: entry.startsAt.toISOString(),
      endsAt: entry.endsAt.toISOString(),
      revision: entry.revision,
    };
    const reschedule = (days: number, evidence = originalPeriod) =>
      suggestion(
        'RESCHEDULE',
        {
          kind: 'entry',
          id: entry.id,
          startsAt: block(days).startsAt,
          endsAt: block(days).endsAt,
        },
        { originalPeriod: evidence },
      );
    const accepted = await reschedule(3);
    const outdated = await reschedule(4);
    await expect(
      actions.resolve(owner.keycloakId, accepted.id, 'ACCEPTED'),
    ).resolves.toMatchObject({ status: 'ACCEPTED' });
    expect(
      (
        await call('PATCH', '/calendar/entries/' + entry.id, {
          ...originalPeriod,
          revision: 1,
        })
      ).statusCode,
    ).toBe(200);
    await expect(
      actions.resolve(owner.keycloakId, outdated.id, 'ACCEPTED'),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      await fx.db.calendarEntry.findUnique({ where: { id: entry.id } }),
    ).toMatchObject({ revision: 2 });
  });
});

it('handles untimed habits, orphaned blocks, and civil deadlines consistently across query windows', async () => {
  await withAgenda(async ({ owner, other, call }) => {
    const date = '2024-03-10';
    const userId = owner.id;
    const habit = await fx.db.habit.create({
      data: {
        userId,
        name: 'Untimed',
        startDate: instant('2024-03-01'),
        weekdays: [0],
        logs: {
          create: {
            date: instant('2024-03-05'),
            completedAt: instant('2024-03-05T11:00:00Z'),
          },
        },
      },
    });
    const foreign = await fx.task(other.id);
    const blocks = '/calendar/entries';
    const payload = {
      startsAt: '2024-03-05T09:00:00-05:00',
      endsAt: '2024-03-10T09:00:00-04:00',
    };
    await fx.db.calendarEntry.create({
      data: {
        userId,
        taskId: foreign.id,
        startsAt: instant(payload.startsAt),
        endsAt: instant(payload.endsAt),
      },
    });
    const block = (
      await call('POST', blocks, { ...payload, habitId: habit.id })
    ).json();
    const goal = await call('POST', '/goals', {
      title: 'Civil goal',
      dueAt: date,
    });
    const task = await call('POST', '/tasks', {
      title: 'Civil task',
      dueAt: date,
    });
    expect(goal.statusCode).toBe(201);
    expect(task.statusCode).toBe(201);
    expect(goal.json().dueAt).toBe('2024-03-11T03:59:59.999Z');
    expect(task.json().dueAt).toBe(goal.json().dueAt);
    const goalBlock = await call('POST', blocks, {
      goalId: goal.json().id,
      startsAt: '2024-03-10T10:00:00-04:00',
      endsAt: '2024-03-10T11:00:00-04:00',
    });
    expect(goalBlock.statusCode).toBe(201);
    expect(
      (
        await call('PATCH', blocks + '/' + block.id, {
          revision: 0,
          endsAt: payload.startsAt,
        })
      ).statusCode,
    ).toBe(400);
    const day = (
      await call('GET', '/calendar?from=2024-03-10&to=2024-03-10')
    ).json().days[0];
    const month = (
      await call('GET', '/calendar?from=2024-03-01&to=2024-03-31')
    ).json().days[9];
    expect(day).toEqual(month);
    expect(day.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'RECURRENCE',
          entityId: habit.id,
          allDay: true,
          endsAt: null,
        }),
        expect.objectContaining({
          id: 'entry:' + block.id,
          completed: true,
          occurrenceDate: '2024-03-05',
        }),
        expect.objectContaining({
          source: 'DEADLINE',
          entityId: goal.json().id,
          endsAt: null,
        }),
      ]),
    );
    expect(day.items).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entityId: foreign.id }),
      ]),
    );
    await fx.db.habit.delete({ where: { id: habit.id } });
    expect(
      await fx.db.calendarEntry.findUnique({ where: { id: block.id } }),
    ).toMatchObject({ habitId: null });
    expect(
      (await call('GET', '/calendar?from=' + date + '&to=' + date)).body,
    ).not.toContain(block.id);
    expect((await call('DELETE', blocks + '/' + block.id)).statusCode).toBe(
      200,
    );
  });
});

it('confirms a WhatsApp plan only through its linked conversation', async () => {
  await withAgenda(async ({ owner, actions, calendar }) => {
    const task = await fx.task(owner.id);
    const conversation = await fx.db.aIConversation.create({
      data: { userId: owner.id, origin: 'WHATSAPP' },
    });
    const account = await fx.db.whatsAppAccount.create({
      data: { userId: owner.id, conversationId: conversation.id, active: true },
    });
    const message = await fx.db.aIMessage.create({
      data: {
        conversationId: conversation.id,
        role: 'ASSISTANT',
        content: 'Plano sintético',
      },
    });
    const start = DateTime.now()
      .setZone('America/New_York')
      .plus({ days: 5 })
      .startOf('day')
      .plus({ hours: 10 });
    const plan = await fx.db.aISuggestion.create({
      data: {
        userId: owner.id,
        messageId: message.id,
        type: 'DAILY_PLAN',
        title: 'Plano',
        reason: 'Fixture',
        payload: {
          blocks: [
            {
              taskId: task.id,
              startsAt: start.toISO()!,
              endsAt: start.plus({ hours: 2 }).toISO()!,
            },
          ],
        },
      },
    });
    const link = { accountId: account.id, conversationId: conversation.id };
    await expect(
      actions.resolve(owner.keycloakId, plan.id, 'ACCEPTED', {
        ...link,
        conversationId: task.id,
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      actions.resolve(owner.keycloakId, plan.id, 'ACCEPTED', link),
    ).resolves.toMatchObject({
      status: 'ACCEPTED',
      evidence: { warnings: [expect.stringContaining('capacidade diária')] },
    });
    await actions.resolve(owner.keycloakId, plan.id, 'ACCEPTED', link);
    expect(
      await fx.db.calendarEntry.count({ where: { userId: owner.id } }),
    ).toBe(1);
    const date = start.toISODate()!;
    const agenda = await calendar.findAll(owner.keycloakId, {
      from: date,
      to: date,
    });
    expect(agenda.days[0]).toMatchObject({
      overloaded: true,
      items: [expect.objectContaining({ origin: 'WHATSAPP' })],
    });
  });
});

it('limits upcoming events and rejects an obsolete event reschedule from the assistant', async () => {
  await withAgenda(async ({ owner, other, actions, call }) => {
    const day = DateTime.now()
      .setZone('America/New_York')
      .plus({ days: 8 })
      .startOf('day');
    const event = (hour: number) => ({
      title: 'Future appointment',
      startsAt: day.plus({ hours: hour }).toISO()!,
      endsAt: day.plus({ hours: hour + 1 }).toISO()!,
    });
    const created = [];
    for (const hour of [16, 12, 11, 9]) {
      const response = await call('POST', '/events', event(hour));
      expect(response.statusCode).toBe(201);
      created.push(response.json());
    }
    const upcoming = await call('GET', '/events?upcoming=true');
    expect(upcoming.statusCode).toBe(200);
    expect(upcoming.json().map((row: { id: string }) => row.id)).toEqual([
      created[3].id,
      created[2].id,
      created[1].id,
    ]);
    expect(
      (await call('GET', '/events?upcoming=true&from=2024-03-10&to=2024-03-10'))
        .statusCode,
    ).toBe(400);
    const original = created[3];
    const suggestion = await fx.db.aISuggestion.create({
      data: {
        userId: owner.id,
        title: 'Move',
        reason: 'Fixture',
        type: 'RESCHEDULE',
        payload: {
          kind: 'event',
          id: original.id,
          startsAt: event(10).startsAt,
          endsAt: event(10).endsAt,
        },
        evidence: {
          originalPeriod: {
            startsAt: original.startsAt,
            endsAt: original.endsAt,
            revision: original.revision,
          },
        },
      },
    });
    const path = '/events/' + original.id;
    const edited = await call('PATCH', path, {
      revision: 0,
      title: 'Updated',
      location: null,
      description: null,
    });
    expect(edited.statusCode).toBe(200);
    await expect(
      actions.resolve(owner.keycloakId, suggestion.id, 'ACCEPTED'),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      (await call('DELETE', path, undefined, other.keycloakId)).statusCode,
    ).toBe(404);
    expect((await call('DELETE', path)).statusCode).toBe(200);
  });
});
