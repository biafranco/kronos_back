import { ConfigService } from '@nestjs/config';
import { AIRateLimitService } from '../../src/ai/services/ai-rate-limit.service.js';
import { randomUUID } from 'node:crypto';
import { GroupsService } from '../../src/social/groups.service.js';
import { FriendsService } from '../../src/social/friends.service.js';
import { CompetitionsService } from '../../src/social/competitions.service.js';
import { SocialAccessService } from '../../src/social/social-access.service.js';
import { CalendarService } from '../../src/calendar/calendar.service.js';
import { GamificationService } from '../../src/gamification/gamification.service.js';
import { integrationFixtures } from './fixtures.js';

const fx = integrationFixtures();

it('freezes competition inputs at the deadline, retains first scoring date and finalizes concurrently', async () => {
  const [owner, other, outside] = await Promise.all([
    fx.user(),
    fx.user(),
    fx.user(),
  ]);
  const group = await fx.db.group.create({
    data: {
      name: 'Cutoff',
      creatorId: owner.id,
      members: {
        create: [{ userId: owner.id, role: 'OWNER' }, { userId: other.id }],
      },
    },
  });
  const groups = new GroupsService(fx.db, new SocialAccessService(fx.db));
  const service = new CompetitionsService(
    fx.db,
    new SocialAccessService(fx.db),
  );
  const { id } = await service.create(owner.id, {
    groupId: group.id,
    name: 'Synthetic',
    startsAt: new Date(Date.now() - 60_000).toISOString(),
    endsAt: new Date(Date.now() + 60_000).toISOString(),
    rules: [
      { metric: 'TASKS', pointsPerUnit: 2, dailyCap: 1 },
      { metric: 'CHECK_INS', pointsPerUnit: 3 },
    ],
  });
  const joins = await Promise.all([
    service.participate(owner.id, id),
    service.participate(owner.id, id),
  ]);
  expect(joins[0].id).toBe(joins[1].id);
  await service.participate(other.id, id);
  await expect(service.participate(outside.id, id)).rejects.toMatchObject({
    status: 404,
  });
  const [task, revoked, second, otherTask] = await Promise.all([
    fx.task(owner.id),
    fx.task(owner.id),
    fx.task(owner.id),
    fx.task(other.id),
  ]);
  await fx.tasks.complete(owner.keycloakId, task.id, true);
  const first = await fx.db.competitionContribution.findFirstOrThrow({
    where: { sourceKey: task.id },
  });
  await fx.tasks.complete(owner.keycloakId, task.id, false);
  await fx.tasks.complete(owner.keycloakId, task.id, true);
  expect(
    await fx.db.competitionContribution.findMany({
      where: { sourceKey: task.id },
    }),
  ).toEqual([
    expect.objectContaining({ active: true, occurredAt: first.occurredAt }),
  ]);
  await fx.tasks.complete(owner.keycloakId, revoked.id, true);
  await fx.tasks.complete(owner.keycloakId, revoked.id, false);
  await fx.tasks.complete(owner.keycloakId, second.id, true);
  await fx.tasks.complete(other.keycloakId, otherTask.id, true);
  await service.checkIn(owner.id, id);
  await service.checkIn(owner.id, id);
  await service.checkIn(other.id, id);
  await expect(service.finalize(owner.id, id)).rejects.toMatchObject({
    status: 409,
  });
  await expect(groups.remove(owner.id, group.id)).rejects.toMatchObject({
    status: 409,
  });
  const cutoff = new Date();
  await fx.db.competition.update({ where: { id }, data: { endsAt: cutoff } });
  await fx.tasks.complete(owner.keycloakId, task.id, false);
  await fx.tasks.complete(owner.keycloakId, second.id, false);
  const late = await fx.db.task.create({
    data: {
      title: 'Late synthetic',
      userId: owner.id,
      status: 'COMPLETED',
      completedAt: new Date(cutoff.getTime() - 1),
    },
  });
  expect(
    await fx.db.competitionContribution.count({
      where: { sourceKey: late.id },
    }),
  ).toBe(0);
  expect(
    await fx.db.competitionContribution.findFirst({
      where: { sourceKey: task.id },
    }),
  ).toMatchObject({ active: true });
  expect(
    await fx.db.competitionContribution.findFirst({
      where: { sourceKey: revoked.id },
    }),
  ).toMatchObject({ active: false });
  const before = await service.detail(owner.id, id);
  expect(before.ranking.map((row) => [row.score, row.rank])).toEqual([
    [5, 1],
    [5, 1],
  ]);
  expect(await fx.db.competition.findUnique({ where: { id } })).toMatchObject({
    finishedAt: null,
  });
  const [firstClose, secondClose] = await Promise.all([
    service.finalize(owner.id, id),
    service.finalize(other.id, id),
  ]);
  expect(firstClose.ranking.map((row) => [row.score, row.rank])).toEqual(
    secondClose.ranking.map((row) => [row.score, row.rank]),
  );
  expect(await fx.db.competition.findUnique({ where: { id } })).toMatchObject({
    status: 'FINISHED',
    finishedAt: cutoff,
  });
  await expect(service.checkIn(owner.id, id)).rejects.toMatchObject({
    status: 409,
  });
  await groups.remove(owner.id, group.id);
  expect(await groups.list(owner.id)).toEqual([]);
  await expect(groups.detail(owner.id, group.id)).rejects.toMatchObject({
    status: 404,
  });
  expect(
    (await service.detail(owner.id, id)).ranking.map((row) => [
      row.score,
      row.rank,
    ]),
  ).toEqual([
    [5, 1],
    [5, 1],
  ]);
  await expect(service.checkIn(owner.id, id)).rejects.toMatchObject({
    status: 404,
  });
});

it('preserves awarded XP when an activity is archived and hides all its blocks during a concurrent write', async () => {
  const user = await fx.user();
  const task = await fx.task(user.id);
  await fx.tasks.complete(user.keycloakId, task.id, true);
  const original = await fx.xp(user.id, 'task:' + task.id);
  const calendar = new CalendarService(fx.db);
  const date = '2035-08-10';
  await Promise.allSettled([
    fx.tasks.remove(user.keycloakId, task.id),
    calendar.createEntry(user.keycloakId, {
      taskId: task.id,
      startsAt: date + 'T10:00:00Z',
      endsAt: date + 'T11:00:00Z',
    }),
  ]);
  expect(await fx.db.task.findUnique({ where: { id: task.id } })).toMatchObject(
    { archivedAt: expect.any(Date) },
  );
  expect(
    (await calendar.findAll(user.keycloakId, { from: date, to: date })).days[0]
      .items,
  ).toEqual([]);
  expect(await fx.xp(user.id, 'task:' + task.id)).toEqual(original);
  await expect(
    fx.tasks.complete(user.keycloakId, task.id, false),
  ).rejects.toMatchObject({ status: 404 });
});

it('keeps the gamification GET projection free of reward and challenge writes', async () => {
  const user = await fx.user();
  const service = new GamificationService(fx.db);
  const task = await fx.task(user.id);
  await fx.tasks.complete(user.keycloakId, task.id, true);
  const before = await fx.xp(user.id);
  await service.getOverview(user.keycloakId);
  expect(await fx.db.dailyChallenge.count({ where: { userId: user.id } })).toBe(
    0,
  );
  expect(await fx.xp(user.id)).toEqual(before);
  await Promise.all([
    service.getOverview(user.keycloakId, true),
    service.getOverview(user.keycloakId, true),
  ]);
  expect(await fx.db.dailyChallenge.count({ where: { userId: user.id } })).toBe(
    1,
  );
  const xp = await fx.xp(user.id);
  expect(new Set(xp.map((row) => row.sourceKey)).size).toBe(xp.length);
});

it('keeps identical standalone completion sources isolated across accounts', async () => {
  const [user, other] = await Promise.all([fx.user(), fx.user()]);
  const sourceKey = 'synthetic:' + randomUUID();
  await fx.db.experienceLog.createMany({
    data: [user, other].map(({ id }) => ({
      userId: id,
      sourceKey,
      reason: 'Fixture',
      points: 1,
    })),
  });
  expect(await fx.xp(user.id, sourceKey)).toHaveLength(1);
  expect(await fx.xp(other.id, sourceKey)).toHaveLength(1);
});

it('pages social relationships by scoped cursors without disclosing foreign cursors', async () => {
  const [owner, friend, other] = await Promise.all([
    fx.user(),
    fx.user(),
    fx.user(),
  ]);
  const social = new SocialAccessService(fx.db);
  const groups = new GroupsService(fx.db, social);
  const first = await groups.create(owner.id, {
    name: 'First fixture',
    visibility: 'PRIVATE',
  });
  const second = await groups.create(owner.id, {
    name: 'Second fixture',
    visibility: 'PRIVATE',
  });
  const foreign = await groups.create(other.id, {
    name: 'Foreign fixture',
    visibility: 'PRIVATE',
  });
  const page = await groups.list(owner.id, { limit: 1 });
  const next = await groups.list(owner.id, { limit: 1, after: page[0].id });
  expect(new Set([...page, ...next].map((row) => row.id))).toEqual(
    new Set([first.id, second.id]),
  );
  await expect(
    groups.list(owner.id, { after: foreign.id }),
  ).rejects.toMatchObject({ status: 404 });

  const friends = new FriendsService(fx.db, social);
  const relationship = await friends.request(owner.id, friend.id);
  const received = await friends.list(friend.id, {
    section: 'incoming',
    limit: 1,
  });
  expect(received.incoming).toEqual([
    expect.objectContaining({ id: relationship.id }),
  ]);
  expect(
    (
      await friends.list(friend.id, {
        section: 'incoming',
        after: relationship.id,
      })
    ).incoming,
  ).toEqual([]);
  await expect(
    friends.list(other.id, { section: 'incoming', after: relationship.id }),
  ).rejects.toMatchObject({ status: 404 });
});

it('reserves inference per conversation and recovers immediately after failure', async () => {
  const service = new AIRateLimitService(fx.db, new ConfigService());
  const key = randomUUID();
  let entered: () => void = () => undefined;
  let release: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const finish = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = service.withConversationLease(key, async () => {
    entered();
    await finish;
    return 'first';
  });
  await started;
  const second = vi.fn(async () => 'second');
  try {
    await expect(
      service.withConversationLease(key, second),
    ).rejects.toMatchObject({ status: 409 });
    expect(second).not.toHaveBeenCalled();
  } finally {
    release();
  }
  await expect(first).resolves.toBe('first');
  await expect(
    service.withConversationLease(key, async () => {
      throw new Error('synthetic outage');
    }),
  ).rejects.toThrow('synthetic outage');
  await expect(service.withConversationLease(key, second)).resolves.toBe(
    'second',
  );
});

it('deduplicates simultaneous requests and invitations without bypassing role or blocking', async () => {
  const [owner, friend, outsider] = await Promise.all([
    fx.user(),
    fx.user(),
    fx.user(),
  ]);
  const access = new SocialAccessService(fx.db);
  const friends = new FriendsService(fx.db, access);
  const groups = new GroupsService(fx.db, access);
  const [request, repeated] = await Promise.all([
    friends.request(owner.id, friend.id),
    friends.request(owner.id, friend.id),
  ]);
  expect(request.id).toBe(repeated.id);
  await expect(
    friends.decide(outsider.id, request.id, 'ACCEPTED'),
  ).rejects.toMatchObject({ status: 404 });
  await friends.decide(friend.id, request.id, 'ACCEPTED');
  const group = await groups.create(owner.id, {
    name: 'Invitation fixture',
    visibility: 'PRIVATE',
  });
  const [invite, repeatedInvite] = await Promise.all([
    groups.invite(owner.id, group.id, friend.id),
    groups.invite(owner.id, group.id, friend.id),
  ]);
  expect(invite.id).toBe(repeatedInvite.id);
  await expect(
    groups.decideInvite(outsider.id, invite.id, true),
  ).rejects.toMatchObject({ status: 404 });
  await friends.block(friend.id, owner.id);
  expect(await groups.invitations(friend.id)).toEqual([]);
  await expect(
    groups.decideInvite(friend.id, invite.id, true),
  ).rejects.toMatchObject({ status: 404 });
  await friends.unblock(friend.id, owner.id);
  await groups.decideInvite(friend.id, invite.id, true);
  await expect(
    groups.setRole(friend.id, group.id, owner.id, 'MEMBER'),
  ).rejects.toMatchObject({ status: 403 });
});

it('preserves legitimate subtask XP on deletion but revokes it on a prior reopening', async () => {
  const user = await fx.user();
  const task = await fx.task(user.id);
  const [deleted, reopened] = await Promise.all([
    fx.subtask(task.id),
    fx.subtask(task.id),
  ]);
  await fx.tasks.updateSubtask(user.keycloakId, task.id, deleted.id, {
    completed: true,
  });
  await fx.tasks.updateSubtask(user.keycloakId, task.id, reopened.id, {
    completed: true,
  });
  await fx.tasks.updateSubtask(user.keycloakId, task.id, reopened.id, {
    completed: false,
  });
  await Promise.all([
    fx.tasks.removeSubtask(user.keycloakId, task.id, deleted.id),
    fx.tasks.removeSubtask(user.keycloakId, task.id, reopened.id),
  ]);
  expect(await fx.xp(user.id, 'subtask:' + deleted.id)).toHaveLength(1);
  expect(await fx.xp(user.id, 'subtask:' + reopened.id)).toHaveLength(0);
});
