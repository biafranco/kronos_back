import { integrationFixtures } from './fixtures.js';

const fx = integrationFixtures();

it('paginates completed tasks by completion date and hides foreign and archived tasks', async () => {
  const [owner, other] = await Promise.all([fx.user(), fx.user()]);
  const [first, second, foreign, archived, open] = await Promise.all([
    fx.task(owner.id), fx.task(owner.id), fx.task(other.id), fx.task(owner.id), fx.task(owner.id),
  ]);
  for (const task of [first, second, archived]) await fx.tasks.complete(owner.keycloakId, task.id, true);
  await fx.tasks.complete(other.keycloakId, foreign.id, true);
  await fx.tasks.remove(owner.keycloakId, archived.id);
  const left = await fx.tasks.findAll(owner.keycloakId, { history: 'completed', limit: 1 });
  const right = await fx.tasks.findAll(owner.keycloakId, { history: 'completed', after: left[0].id, limit: 1 });
  expect(new Set([...left, ...right].map(row => row.id))).toEqual(new Set([first.id, second.id]));
  expect(await fx.tasks.findAll(owner.keycloakId, { history: 'archived', q: 'synthetic' })).toEqual([
    expect.objectContaining({ id: archived.id, completedAt: expect.any(Date) }),
  ]);
  await expect(fx.tasks.findAll(owner.keycloakId, { history: 'completed', after: foreign.id })).rejects.toMatchObject({ status: 404 });
  await fx.tasks.complete(owner.keycloakId, first.id, false);
  expect(await fx.tasks.findAll(owner.keycloakId, { history: 'completed' })).toEqual([expect.objectContaining({ id: second.id })]);
  expect((await fx.tasks.findAll(owner.keycloakId)).map(row => row.id)).toContain(open.id);
});

it('paginates archived goals and habits without exposing another owner', async () => {
  const [owner, other] = await Promise.all([fx.user(), fx.user()]);
  const archivedAt = new Date('2026-12-06T12:00:00Z');
  const goal = (userId: string, title: string) => fx.db.goal.create({ data: { userId, title, archivedAt } });
  const habit = (userId: string, name: string) => fx.db.habit.create({ data: {
    userId, name, archivedAt, startDate: archivedAt, weekdays: [0],
  } });
  const [firstGoal, secondGoal, foreignGoal, firstHabit, secondHabit, foreignHabit] = await Promise.all([
    goal(owner.id, 'Review notes'), goal(owner.id, 'Review references'), goal(other.id, 'Review private'),
    habit(owner.id, 'Review notes'), habit(owner.id, 'Review references'), habit(other.id, 'Review private'),
  ]);

  for (const [service, first, second, foreign] of [
    [fx.goals, firstGoal, secondGoal, foreignGoal],
    [fx.habits, firstHabit, secondHabit, foreignHabit],
  ] as const) {
    const page = await service.findArchived(owner.keycloakId, { q: 'review', limit: 1 });
    const next = await service.findArchived(owner.keycloakId, { q: 'review', limit: 1, after: page[0].id });
    expect([...page, ...next].map(row => row.id)).toEqual([first.id, second.id].sort().reverse());
    await expect(service.findArchived(owner.keycloakId, { after: foreign.id })).rejects.toMatchObject({ status: 404 });
    expect(await service.findArchived(owner.keycloakId, { q: 'private' })).toEqual([]);
  }
});
