import { randomUUID } from 'node:crypto';
import { authorizationRoutes } from './authorization-routes.js';
import { UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from '../../src/app.module.js';
import { AuthService } from '../../src/auth/auth.service.js';
import { configureHttp } from '../../src/configure-http.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { integrationFixtures } from './fixtures.js';

const fx = integrationFixtures();

async function withAccounts(
  verify: (context: Awaited<ReturnType<typeof setup>>) => Promise<void>,
) {
  const context = await setup();
  try {
    await verify(context);
  } finally {
    await context.app.close();
  }
}

async function setup() {
  const owner = await fx.user();
  const other = await fx.user();
  const friend = await fx.user();
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService).useValue(fx.db)
    .overrideProvider(AuthService).useValue({
      validateToken(token: string) {
        const account = [owner, other, friend].find(item => item.keycloakId === token);
        if (!account) throw new UnauthorizedException();
        return { sub: account.keycloakId, email: account.email, preferred_username: account.username };
      },
    }).compile();

  const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), { rawBody: true });
  configureHttp(app);
  await app.init();
  const call = (url: string, subject?: string, method = 'GET', payload?: object) =>
    app.inject({
      url: `/api${url}`,
      method: method as 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT',
      payload,
      headers: subject ? { Authorization: `Bearer ${subject}` } : {},
    });
  return { app, owner, other, friend, call };
}

it('matches the registered route contract and enforces default auth before validation', async () => {
  await withAccounts(async ({ app, call }) => {
    const server = app.getHttpAdapter().getInstance();
    const routes = authorizationRoutes.flatMap(([url, methods]) =>
      methods.split(' ').map(method => ({ url, method })));
    expect(routes).toHaveLength(95);
    for (const { url, method } of routes) {
      expect(server.hasRoute({ url, method: method as 'GET' }), `${method} ${url}`).toBe(true);
      const target = url.slice(4).replace(/:[^/]+/g, parameter =>
        parameter === ':date' ? '2026-12-06' : randomUUID());
      const status = ['/api', '/api/ready'].includes(url) ? 200 : url === '/api/whatsapp/webhook' ? 503 : 401;
      const response = await call(target, undefined, method);
      expect(response.statusCode, `${method} ${url}`).toBe(status);
      if (status === 401) {
        expect((await call(target, 'invalid-token', method)).statusCode, `${method} ${url}`).toBe(401);
      }
    }
  });
});

it('enforces ownership, group role, blocking and persistent discovery quotas', async () => {
  await withAccounts(async ({ owner, other, call }) => {
    expect((await call('')).statusCode).toBe(200);
    expect((await call('/tasks')).statusCode).toBe(401);
    expect((await call('/social/groups')).statusCode).toBe(401);

    const task = await fx.task(owner.id);
    const ownUrl = `/tasks/${task.id}`;
    expect((await call(ownUrl, owner.keycloakId)).statusCode).toBe(200);
    expect((await call(ownUrl, owner.keycloakId, 'PATCH', { title: 'Own task edited' })).statusCode).toBe(200);
    expect((await call(ownUrl, other.keycloakId)).statusCode).toBe(404);
    expect((await call(ownUrl, other.keycloakId, 'PATCH', { title: 'Forbidden' })).statusCode).toBe(404);
    expect((await call(ownUrl, other.keycloakId, 'DELETE')).statusCode).toBe(404);
    expect((await call(ownUrl, owner.keycloakId, 'PATCH', { userId: other.id })).statusCode).toBe(400);
    expect((await call(ownUrl, owner.keycloakId, 'DELETE')).statusCode).toBe(200);

    const created = await call('/social/groups', owner.keycloakId, 'POST', { name: 'Private test', visibility: 'PRIVATE' });
    expect(created.statusCode).toBe(201);
    const groupId: string = created.json().id;
    expect((await call(`/social/groups/${groupId}`, other.keycloakId)).statusCode).toBe(404);
    await fx.db.groupMember.create({ data: { userId: other.id, groupId, role: 'MEMBER' } });
    expect((await call(`/social/groups/${groupId}`, other.keycloakId)).statusCode).toBe(200);
    expect((await call(`/social/groups/${groupId}`, other.keycloakId, 'PATCH', { name: 'Denied', visibility: 'PRIVATE' })).statusCode).toBe(403);

    const search = `/social/people?q=${encodeURIComponent(owner.email)}`;
    await fx.db.userPreferences.create({ data: { userId: owner.id, dailyWorkloadLimitMinutes: 45 } });
    const settings = '/users/me/preferences';
    expect((await call(settings, other.keycloakId, 'PATCH', {
      userId: owner.id, discoverableByEmail: false,
    })).statusCode).toBe(400);
    expect((await call(settings, owner.keycloakId, 'PATCH', { discoverableByEmail: null })).statusCode).toBe(400);
    const optedOut = await call(settings, owner.keycloakId, 'PATCH', { discoverableByEmail: false });
    expect(optedOut.statusCode).toBe(200);
    expect(optedOut.json()).toMatchObject({ discoverableByEmail: false, dailyWorkloadLimitMinutes: 45 });
    expect((await call(search, other.keycloakId)).json()).toEqual([]);
    expect((await call(settings, owner.keycloakId, 'PATCH', { discoverableByEmail: true })).statusCode).toBe(200);
    const result = await call(search, other.keycloakId);
    expect(result.statusCode).toBe(200);
    const identityKeys = ['avatarUrl', 'id', 'name', 'username'];
    expect(Object.keys(result.json()[0]).sort()).toEqual([...identityKeys, 'relationship'].sort());
    const profile = await call(`/social/people/${owner.id}`, other.keycloakId);
    expect(profile.statusCode).toBe(200);
    expect(Object.keys(profile.json()).sort()).toEqual([...identityKeys, 'stats'].sort());
    expect(profile.json().stats).toBeNull();
    const self = await call('/users/me', other.keycloakId);
    expect(self.json()).toMatchObject({ email: other.email });
    expect(self.json()).not.toHaveProperty('keycloakId');
    expect(JSON.stringify(self.json())).not.toContain(owner.email);
    expect(result.json()).toEqual(expect.arrayContaining([expect.objectContaining({ id: owner.id })]));
    expect((await call(`/social/blocks/${other.id}`, owner.keycloakId, 'POST')).statusCode).toBe(201);
    expect((await call(`/social/people/${owner.id}`, other.keycloakId)).statusCode).toBe(404);
    expect((await call(search, other.keycloakId)).json()).toEqual([]);
    const parallel = await Promise.all(Array.from({ length: 8 }, () => call(search, other.keycloakId)));
    expect(parallel.filter(response => response.statusCode === 429).length).toBeGreaterThan(0);
    expect(parallel.find(response => response.statusCode === 429)?.headers['retry-after']).toBeDefined();
  });
});

it('isolates populated private resources across activity and assistant endpoints', async () => {
  await withAccounts(async ({ owner, other, call }) => {
    const userId = owner.id;
    const title = 'Private fixture ' + randomUUID();
    const startsAt = new Date('2026-12-06T12:00:00Z');
    const endsAt = new Date('2026-12-06T13:00:00Z');
    const task = await fx.task(userId);
    const [subtask, { goal, milestone }, category, event, habit, session, conversation, suggestion] =
      await Promise.all([
        fx.subtask(task.id),
        fx.goalWithMilestone(userId),
        fx.db.category.create({ data: { userId, name: title } }),
        fx.db.event.create({ data: { userId, title, startsAt, endsAt } }),
        fx.db.habit.create({ data: { userId, name: title, startDate: startsAt, weekdays: [0] } }),
        fx.runningSession(owner.keycloakId),
        fx.db.aIConversation.create({ data: { userId, title } }),
        fx.db.aISuggestion.create({ data: { userId, title, reason: title, payload: {}, type: 'INSIGHT' } }),
        fx.db.userPreferences.create({ data: { userId: other.id, aiEnabled: true } }),
      ]);
    const entry = await fx.db.calendarEntry.create({ data: { userId, startsAt, endsAt, taskId: task.id } });

    const xp = await fx.db.experienceLog.create({ data: { userId, points: 13, reason: title, sourceKey: title } });
    const readLists = [
      ['/tasks', task.id], ['/categories', category.id], ['/goals', goal.id],
      ['/habits', habit.id], ['/events?from=2026-12-06&to=2026-12-07', event.id],
      ['/focus/sessions', session.id], ['/focus/active', session.id],
      ['/gamification/experience', xp.id], ['/gamification/overview', xp.id], ['/ai/conversations', conversation.id],
      ['/ai/suggestions', suggestion.id], ['/calendar?from=2026-12-06&to=2026-12-07', event.id],
    ];
    for (const [path, id] of readLists) {
      const own = await call(path, owner.keycloakId);
      const foreign = await call(path, other.keycloakId);
      expect(own.statusCode, path).toBe(200);
      expect(own.body, path).toContain(id);
      expect(foreign.statusCode, path).toBe(200);
      expect(foreign.body, path).not.toContain(id);
      expect(foreign.body, path).not.toContain(title);
    }

    const resourceProbes: [string, string, object?][] = [
      ['POST', '/tasks', { title, categoryId: category.id }],
      ['POST', '/goals', { title, categoryId: category.id }],
      ['POST', '/habits', { name: title, startDate: '2026-12-06', weekdays: [0], categoryId: category.id }],
      ['POST', '/events', { title, startsAt, endsAt, categoryId: category.id }],
      ['POST', '/calendar/entries', { startsAt, endsAt, taskId: task.id }],
      ['POST', '/focus/sessions', { phase: 'FOCUS', plannedSeconds: 60, taskId: task.id }],
      ['GET', '/events/' + event.id], ['PATCH', '/events/' + event.id, { title }], ['DELETE', '/events/' + event.id],
      ['PATCH', '/calendar/entries/' + entry.id, { startsAt }], ['DELETE', '/calendar/entries/' + entry.id],
      ['PATCH', '/categories/' + category.id, { name: title }], ['DELETE', '/categories/' + category.id],
      ['GET', '/goals/' + goal.id], ['PATCH', '/goals/' + goal.id, { title }], ['DELETE', '/goals/' + goal.id],
      ['PATCH', '/goals/' + goal.id + '/complete', { completed: true }],
      ['POST', '/goals/' + goal.id + '/milestones', { title }],
      ['PATCH', '/goals/' + goal.id + '/milestones/' + milestone.id, { title }],
      ['DELETE', '/goals/' + goal.id + '/milestones/' + milestone.id],
      ['GET', '/habits/' + habit.id], ['PATCH', '/habits/' + habit.id, { name: title }], ['DELETE', '/habits/' + habit.id],
      ['PUT', '/habits/' + habit.id + '/logs/2026-12-06', { amount: 1 }],
      ['PATCH', '/tasks/' + task.id + '/complete', { completed: true }],
      ['POST', '/tasks/' + task.id + '/subtasks', { title }],
      ['PATCH', '/tasks/' + task.id + '/subtasks/' + subtask.id, { title }],
      ['DELETE', '/tasks/' + task.id + '/subtasks/' + subtask.id],
      ['GET', '/ai/conversations/' + conversation.id], ['DELETE', '/ai/conversations/' + conversation.id],
      ['POST', '/ai/conversations/' + conversation.id + '/messages', { content: title }],
      ['POST', '/ai/suggestions/' + suggestion.id + '/accept'],
      ['POST', '/ai/suggestions/' + suggestion.id + '/reject'],
      ...['resume', 'pause', 'complete', 'cancel'].map((action): [string, string] =>
        ['PATCH', '/focus/sessions/' + session.id + '/' + action]),
    ];
    for (const [method, path, payload] of resourceProbes) {
      const response = await call(path, other.keycloakId, method, payload);
      expect(response.statusCode, method + ' ' + path).toBe(404);
      expect(response.body).not.toContain(title);
    }
  });
});

it('projects private identity, invitation and WhatsApp fields for each viewer', async () => {
  await withAccounts(async ({ owner, other, friend, call }) => {
    const invitationHash = randomUUID();
    const linkCodeHash = randomUUID();
    const providerId = randomUUID();
    const phone = '5500000000000';
    const group = await fx.db.group.create({
      data: {
        name: 'Private group', creatorId: owner.id,
        members: { create: { userId: owner.id, role: 'OWNER' } },
        invitations: { create: { codeHash: invitationHash, creatorId: owner.id, recipientId: friend.id, expiresAt: new Date(Date.now() + 60000) } },
      },
      include: { invitations: true },
    });
    const competition = await fx.db.competition.create({
      data: {
        groupId: group.id, name: 'Private competition', status: 'OPEN',
        startsAt: new Date(Date.now() - 60000), endsAt: new Date(Date.now() + 60000),
      },
    });
    const friendship = await fx.db.friendship.create({
      data: {
        requesterId: owner.id, recipientId: friend.id,
        pairKey: [owner.id, friend.id].sort().join(':'),
      },
    });
    const whatsappConversation = await fx.db.aIConversation.create({ data: { userId: owner.id, origin: 'WHATSAPP' } });
    const account = await fx.db.whatsAppAccount.create({
      data: {
        userId: owner.id, active: true, verifiedAt: new Date(), phone, linkCodeHash,
        conversationId: whatsappConversation.id,
        linkPhone: phone, messages: { create: { providerId, inbound: true, content: 'Private WhatsApp message', status: 'RECEIVED' } },
      },
    });
    const visibleRoutes = [
      [owner.keycloakId, '/social/friends', friendship.id],
      [owner.keycloakId, '/social/groups/' + group.id, group.id],
      [friend.keycloakId, '/social/invitations', group.invitations[0].id],
      [owner.keycloakId, '/social/competitions/' + competition.id, competition.id],
      [owner.keycloakId, '/whatsapp/history', 'Private WhatsApp message'],
      [owner.keycloakId, '/whatsapp/connection', phone],
    ];
    const hidden = [invitationHash, linkCodeHash, providerId, account.id, whatsappConversation.id, owner.email, friend.email,
      owner.keycloakId, friend.keycloakId, '"keycloakId":', '"linkCodeHash":', '"codeHash":', '"providerId":'];
    for (const [subject, path, marker] of visibleRoutes) {
      const response = await call(path, subject);
      expect(response.statusCode, path).toBe(200);
      expect(response.body, path).toContain(marker);
      for (const field of hidden) expect(response.body, path).not.toContain(field);
    }
    const restricted: [string, string, object?][] = [
      ['GET', '/social/groups/' + group.id],
      ['PATCH', '/social/groups/' + group.id, { name: 'Changed', visibility: 'PRIVATE' }],
      ['DELETE', '/social/groups/' + group.id],
      ['POST', '/social/groups/' + group.id + '/membership'],
      ['DELETE', '/social/groups/' + group.id + '/membership'],
      ['PATCH', '/social/groups/' + group.id + '/members/' + owner.id, { role: 'ADMIN' }],
      ['DELETE', '/social/groups/' + group.id + '/members/' + owner.id],
      ['POST', '/social/groups/' + group.id + '/invitations', { userId: friend.id }],
      ['PATCH', '/social/invitations/' + group.invitations[0].id, { accept: true }],
      ['GET', '/social/competitions/' + competition.id],
      ['POST', '/social/competitions', {
        groupId: group.id, name: 'Foreign fixture', startsAt: new Date().toISOString(),
        endsAt: new Date(Date.now() + 60000).toISOString(), rules: [{ metric: 'TASKS', pointsPerUnit: 1 }],
      }],
      ['POST', '/social/competitions/' + competition.id + '/check-ins'],
      ['PATCH', '/social/friends/requests/' + friendship.id, { accept: true }],
      ['POST', '/social/competitions/' + competition.id + '/participants', { accepted: true }],
      ['DELETE', '/social/friends/' + friendship.id],
    ];
    for (const [method, path, payload] of restricted) {
      const response = await call(path, other.keycloakId, method, payload);
      expect([403, 404], method + ' ' + path).toContain(response.statusCode);
      for (const field of hidden) expect(response.body, path).not.toContain(field);
    }
    for (const [path, marker] of [
      ['/social/groups', group.id], ['/social/groups/public', group.id],
      ['/social/invitations', group.invitations[0].id], ['/social/competitions', competition.id],
      ['/social/friends', friendship.id], ['/whatsapp/history', 'Private WhatsApp message'], ['/whatsapp/connection', phone],
    ]) {
      const response = await call(path, other.keycloakId);
      expect(response.statusCode, path).toBe(200);
      expect(response.body, path).not.toContain(marker);
    }
    expect((await call('/whatsapp/connection', other.keycloakId, 'DELETE')).statusCode).toBe(200);
    expect(await fx.db.whatsAppAccount.findUnique({ where: { id: account.id } })).toMatchObject({ active: true });
  });
});
