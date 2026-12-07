import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { XP_REWARDS } from '../../src/gamification/gamification.constants.js';
import { integrationFixtures } from './fixtures.js';

const fx = integrationFixtures();
const plan = { phase: 'FOCUS', plannedSeconds: 60 } as const;

function startedBefore(id: string, seconds: number) {
  const then = new Date(Date.now() - seconds * 1000);
  return fx.db.focusSession.update({
    where: { id },
    data: { startedAt: then, lastResumedAt: then },
  });
}

describe('Focus on PostgreSQL', () => {
  it('creates a paused session with its task and subtask and blocks another start', async () => {
    const user = await fx.user();
    const task = await fx.task(user.id);
    const step = await fx.subtask(task.id);
    const session = await fx.focus.create(user.keycloakId, { ...plan, taskId: task.id, subtaskId: step.id });
    expect(session).toMatchObject({ status: 'PAUSED', plannedSeconds: 60, elapsedSeconds: 0, taskId: task.id, subtaskId: step.id });
    expect(await fx.focus.findActive(user.keycloakId)).toEqual({ ...session, task: { title: task.title }, subtask: { title: step.title } });
    await expect(fx.focus.create(user.keycloakId, plan)).rejects.toBeInstanceOf(ConflictException);
    await fx.focus.cancel(user.keycloakId, session.id);
    expect((await fx.focus.create(user.keycloakId, plan)).id).not.toBe(session.id);
  });

  it('allows only one concurrent creation for the same user through the service and at the database boundary', async () => {
    const user = await fx.user();
    const request = () => fx.focus.create(user.keycloakId, plan);
    const results = await Promise.allSettled([request(), request()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results).toContainEqual({ status: 'rejected', reason: expect.any(ConflictException) });
    expect(await fx.db.focusSession.count({ where: { userId: user.id } })).toBe(1);

    const directUser = await fx.user();
    const data = { ...plan, userId: directUser.id };
    const writes = await Promise.allSettled([
      fx.db.focusSession.create({ data: { ...data, status: 'RUNNING' } }),
      fx.db.focusSession.create({ data: { ...data, status: 'PAUSED' } }),
    ]);
    expect(writes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(writes).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ code: 'P2002' }) });
  });

  it('allows concurrent creations by different users', async () => {
    const [a, b] = await Promise.all([fx.user(), fx.user()]);
    const [first, second] = await Promise.all([fx.focus.create(a.keycloakId, plan), fx.focus.create(b.keycloakId, plan)]);
    expect(first.userId).toBe(a.id);
    expect(second.userId).toBe(b.id);
  });

  it('preserves elapsed time under concurrent pauses and resumes', async () => {
    const user = await fx.user();
    const session = await fx.runningSession(user.keycloakId);
    const backdated = await startedBefore(session.id, 20);
    const pause = () => fx.focus.pause(user.keycloakId, session.id);
    const [first, second] = await Promise.all([pause(), pause()]);
    expect(first.status).toBe('PAUSED');
    expect(first.elapsedSeconds).toBeGreaterThanOrEqual(20);
    expect(second).toEqual(first);
    expect(await fx.focus.findActive(user.keycloakId)).toEqual({ ...first, task: null, subtask: null });
    expect(await fx.db.focusPause.count({ where: { sessionId: session.id, endedAt: null } })).toBe(1);

    const resume = () => fx.focus.resume(user.keycloakId, session.id);
    const [r1, r2] = await Promise.all([resume(), resume()]);
    expect(r1).toMatchObject({ status: 'RUNNING', startedAt: backdated.startedAt, elapsedSeconds: first.elapsedSeconds });
    expect(r2).toEqual(r1);
    expect(await fx.db.focusPause.count({ where: { sessionId: session.id, endedAt: null } })).toBe(0);
  });

  it('completes simultaneously with one XP grant and frees the active slot', async () => {
    const user = await fx.user();
    const session = await fx.runningSession(user.keycloakId);
    await startedBefore(session.id, 75);
    const finish = () => fx.focus.complete(user.keycloakId, session.id);
    const [first, second] = await Promise.all([finish(), finish()]);
    expect(first).toMatchObject({ status: 'COMPLETED', elapsedSeconds: 60, lastResumedAt: null });
    expect(second).toEqual(first);
    expect(await fx.xp(user.id)).toEqual([expect.objectContaining({ points: XP_REWARDS.FOCUS, sourceKey: `focus:${session.id}` })]);
    expect(await fx.focus.findActive(user.keycloakId)).toBeNull();
    expect((await fx.focus.create(user.keycloakId, plan)).id).not.toBe(session.id);
  });

  it('chooses one terminal state when cancellation races completion', async () => {
    const user = await fx.user();
    const session = await fx.runningSession(user.keycloakId);
    await startedBefore(session.id, 75);
    const results = await Promise.allSettled([
      fx.focus.cancel(user.keycloakId, session.id),
      fx.focus.complete(user.keycloakId, session.id),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results).toContainEqual({ status: 'rejected', reason: expect.any(BadRequestException) });
    const current = await fx.db.focusSession.findUniqueOrThrow({ where: { id: session.id } });
    expect(['COMPLETED', 'CANCELLED']).toContain(current.status);
    expect(await fx.xp(user.id)).toHaveLength(current.status === 'COMPLETED' ? 1 : 0);
  });

  it('rejects early or invalid transitions, ignores client elapsed fields, and hides other users’ sessions', async () => {
    const owner = await fx.user();
    const other = await fx.user();
    const forged = { ...plan, elapsedSeconds: 60, startedAt: new Date(0) };
    const session = await fx.focus.create(owner.keycloakId, forged);
    expect(session).toMatchObject({ elapsedSeconds: 0, startedAt: null });
    await expect(fx.focus.complete(owner.keycloakId, session.id)).rejects.toBeInstanceOf(BadRequestException);
    const task = await fx.task(owner.id);
    await expect(fx.focus.create(other.keycloakId, { ...plan, taskId: task.id })).rejects.toBeInstanceOf(NotFoundException);
    await expect(fx.focus.resume(other.keycloakId, session.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(fx.focus.cancel(other.keycloakId, session.id)).rejects.toBeInstanceOf(NotFoundException);
    await fx.focus.resume(owner.keycloakId, session.id);
    await expect(fx.focus.complete(owner.keycloakId, session.id)).rejects.toBeInstanceOf(BadRequestException);
    const cancelled = await fx.focus.cancel(owner.keycloakId, session.id);
    expect(await fx.focus.cancel(owner.keycloakId, session.id)).toEqual(cancelled);
    await expect(fx.focus.pause(owner.keycloakId, session.id)).rejects.toBeInstanceOf(BadRequestException);
    await expect(fx.focus.resume(owner.keycloakId, session.id)).rejects.toBeInstanceOf(BadRequestException);
    await expect(fx.focus.complete(owner.keycloakId, session.id)).rejects.toBeInstanceOf(BadRequestException);
    expect(await fx.xp(owner.id)).toEqual([]);
  });

  it('recovers an expired break without XP when the application reloads', async () => {
    const user = await fx.user();
    const session = await fx.runningSession(user.keycloakId, { ...plan, phase: 'BREAK' });
    await startedBefore(session.id, 75);
    expect(await fx.focus.findActive(user.keycloakId)).toBeNull();
    expect(await fx.db.focusSession.findUniqueOrThrow({ where: { id: session.id } }))
      .toMatchObject({ status: 'COMPLETED', elapsedSeconds: 60 });
    expect(await fx.xp(user.id)).toEqual([]);
  });
});
