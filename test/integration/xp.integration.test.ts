import { NotFoundException, BadRequestException } from '@nestjs/common';
import { GamificationService } from '../../src/gamification/gamification.service.js';
import { HabitsService } from '../../src/habits/habits.service.js';
import { XP_REWARDS } from '../../src/gamification/gamification.constants.js';
import { lockActivityOwner } from '../../src/shared/utils/lock-activity-owner.js';
import { syncTaskCompletion } from '../../src/shared/utils/task-milestone-sync.js';
import { integrationFixtures } from './fixtures.js';

const fx = integrationFixtures();

describe('XP and milestones on PostgreSQL', () => {
  it('awards goal XP only for goal completion and supports reopening and completing again', async () => {
    const user = await fx.user();
    const { goal, milestone } = await fx.goalWithMilestone(user.id);
    const change = (completed: boolean) =>
      fx.goals.updateMilestone(user.keycloakId, goal.id, milestone.id, { completed });

    const done = await change(true);
    expect(done.milestones[0].completedAt).toBeInstanceOf(Date);
    expect((await change(true)).milestones[0].completedAt).toEqual(done.milestones[0].completedAt);
    expect(done.completedAt).toBeNull();
    expect(await fx.xp(user.id)).toEqual([]);

    const completed = await fx.goals.complete(user.keycloakId, goal.id, true);
    expect(await fx.xp(user.id)).toEqual([
      expect.objectContaining({ sourceKey: `goal:${goal.id}`, points: XP_REWARDS.GOAL, occurredAt: completed.completedAt }),
    ]);

    const reopened = await change(false);
    expect(reopened.milestones[0].completedAt).toBeNull();
    expect(reopened.completedAt).toBeNull();
    expect((await change(false)).milestones[0].completedAt).toBeNull();
    expect(await fx.xp(user.id)).toEqual([]);
    await expect(fx.goals.complete(user.keycloakId, goal.id, true)).rejects.toBeInstanceOf(BadRequestException);

    expect((await change(true)).milestones[0].completedAt).toBeInstanceOf(Date);
    expect(await fx.xp(user.id)).toEqual([]);
    const completedAgain = await fx.goals.complete(user.keycloakId, goal.id, true);
    expect(await fx.xp(user.id)).toEqual([
      expect.objectContaining({ sourceKey: `goal:${goal.id}`, occurredAt: completedAgain.completedAt }),
    ]);
    await fx.goals.complete(user.keycloakId, goal.id, false);
    expect(await fx.xp(user.id)).toEqual([]);
  });

  it('synchronizes linked milestones and revokes XP when the task reopens', async () => {
    const user = await fx.user();
    const task = await fx.task(user.id);
    const { goal, milestone } = await fx.goalWithMilestone(user.id, task.id);
    const other = await fx.goalWithMilestone(user.id, task.id);

    const done = await fx.tasks.complete(user.keycloakId, task.id, true);
    const linked = await fx.db.goalMilestone.findMany({ where: { taskId: task.id } });
    expect(linked.map((step) => step.completedAt)).toEqual([done.completedAt, done.completedAt]);
    await fx.goals.complete(user.keycloakId, goal.id, true);
    await fx.goals.complete(user.keycloakId, other.goal.id, true);
    expect(await fx.xp(user.id)).toHaveLength(3);

    await fx.tasks.complete(user.keycloakId, task.id, false);
    expect(await fx.db.goalMilestone.count({ where: { taskId: task.id, completedAt: null } })).toBe(2);
    expect(await fx.db.goal.count({ where: { userId: user.id, completedAt: null } })).toBe(2);
    expect(await fx.xp(user.id)).toEqual([]);

    const updated = await fx.goals.updateMilestone(user.keycloakId, goal.id, milestone.id, { completed: true });
    expect(updated.milestones[0].task?.status).toBe('COMPLETED');
    expect(await fx.xp(user.id)).toEqual([expect.objectContaining({ sourceKey: `task:${task.id}` })]);
  });

  it('serializes concurrent grants and reversals with stable completion timestamps', async () => {
    const user = await fx.user();
    const task = await fx.task(user.id);
    const { goal, milestone } = await fx.goalWithMilestone(user.id, task.id);
    const complete = () => fx.tasks.complete(user.keycloakId, task.id, true);
    const [first, second] = await Promise.all([complete(), complete()]);
    expect(first.completedAt).toBeInstanceOf(Date);
    expect(second.completedAt).toEqual(first.completedAt);
    expect(second.updatedAt).toEqual(first.updatedAt);
    expect(await fx.xp(user.id, `task:${task.id}`)).toHaveLength(1);

    const finishGoal = () => fx.goals.complete(user.keycloakId, goal.id, true);
    const [firstGoal, secondGoal] = await Promise.all([finishGoal(), finishGoal()]);
    expect(secondGoal.completedAt).toEqual(firstGoal.completedAt);
    expect(await fx.xp(user.id, `goal:${goal.id}`)).toHaveLength(1);

    const reopenTask = () => fx.tasks.complete(user.keycloakId, task.id, false);
    const reopenStep = () => fx.goals.updateMilestone(user.keycloakId, goal.id, milestone.id, { completed: false });
    await Promise.all([reopenTask(), reopenStep()]);
    expect(await fx.xp(user.id)).toEqual([]);
    expect(await fx.db.goalMilestone.findUniqueOrThrow({ where: { id: milestone.id } }))
      .toMatchObject({ completedAt: null });
  });

  it('keeps the ledger and linked milestone aligned when completion races reopening', async () => {
    const user = await fx.user();
    const task = await fx.task(user.id);
    const { milestone } = await fx.goalWithMilestone(user.id, task.id);
    await fx.tasks.complete(user.keycloakId, task.id, true);
    await Promise.all([
      fx.tasks.complete(user.keycloakId, task.id, false),
      fx.tasks.complete(user.keycloakId, task.id, true),
    ]);

    const current = await fx.db.task.findUniqueOrThrow({ where: { id: task.id } });
    const step = await fx.db.goalMilestone.findUniqueOrThrow({ where: { id: milestone.id } });
    const xp = await fx.xp(user.id, `task:${task.id}`);
    expect(current.status).toBe(current.completedAt ? 'COMPLETED' : 'PENDING');
    expect(step.completedAt).toEqual(current.completedAt);
    if (current.completedAt) {
      expect(xp).toEqual([expect.objectContaining({ occurredAt: current.completedAt })]);
    } else {
      expect(xp).toEqual([]);
    }
  });

  it('rolls back the task, milestone and XP together on transaction failure', async () => {
    const user = await fx.user();
    const task = await fx.task(user.id);
    const { milestone } = await fx.goalWithMilestone(user.id, task.id);
    const failure = new Error('synthetic failure after writes');

    await expect(fx.db.$transaction(async (tx) => {
      await lockActivityOwner(tx, user.id);
      await syncTaskCompletion(tx, user.id, task.id, true);
      expect(await tx.experienceLog.count({ where: { userId: user.id } })).toBe(1);
      throw failure;
    })).rejects.toBe(failure);

    expect(await fx.db.task.findUniqueOrThrow({ where: { id: task.id } }))
      .toMatchObject({ status: 'PENDING', completedAt: null });
    expect(await fx.db.goalMilestone.findUniqueOrThrow({ where: { id: milestone.id } }))
      .toMatchObject({ completedAt: null });
    expect(await fx.xp(user.id)).toEqual([]);
  });

  it('rejects another account and preserves the owner’s reward', async () => {
    const owner = await fx.user();
    const other = await fx.user();
    const task = await fx.task(owner.id);
    const { goal, milestone } = await fx.goalWithMilestone(owner.id, task.id);
    await fx.tasks.complete(owner.keycloakId, task.id, true);
    await fx.goals.complete(owner.keycloakId, goal.id, true);

    await expect(fx.tasks.complete(other.keycloakId, task.id, false)).rejects.toBeInstanceOf(NotFoundException);
    await expect(fx.goals.updateMilestone(other.keycloakId, goal.id, milestone.id, { completed: false }))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(await fx.xp(owner.id)).toHaveLength(2);
    expect(await fx.xp(other.id)).toEqual([]);
  });

  it('keeps subtask completion and reopening idempotent', async () => {
    const user = await fx.user();
    const task = await fx.task(user.id);
    const step = await fx.subtask(task.id);
    const update = (completed: boolean) => fx.tasks.updateSubtask(user.keycloakId, task.id, step.id, { completed });
    const [one, two] = await Promise.all([update(true), update(true)]);
    expect(one.completedAt).toBeInstanceOf(Date);
    expect(two.completedAt).toEqual(one.completedAt);
    expect(await fx.xp(user.id)).toEqual([expect.objectContaining({ points: XP_REWARDS.SUBTASK })]);
    await Promise.all([update(false), update(false)]);
    expect(await fx.xp(user.id)).toEqual([]);
    await update(true);
    expect(await fx.xp(user.id)).toHaveLength(1);
  });

  it('serializes habit log corrections and daily challenge recalculation', async () => {
    const user = await fx.user();
    await fx.db.user.update({ where: { id: user.id }, data: { timezone: 'UTC' } });
    const day = new Date().toISOString().slice(0, 10);
    const date = new Date(`${day}T00:00:00Z`);
    const habit = await fx.db.habit.create({
      data: {
        userId: user.id, name: 'Synthetic habit', weekdays: [0, 1, 2, 3, 4, 5, 6],
        startDate: date, targetAmount: 2,
      },
    });
    await fx.db.dailyChallenge.create({
      data: {
        userId: user.id, date, code: 'TEST_HABIT', title: 'Synthetic challenge',
        description: 'Complete the test habit', criterion: 'HABITS_COMPLETED', threshold: 1, xp: XP_REWARDS.DAILY_CHALLENGE,
      },
    });
    const habits = new HabitsService(fx.db);
    const gamification = new GamificationService(fx.db);
    const log = (amount: number) => habits.upsertLog(user.keycloakId, habit.id, day, { amount });
    const overview = () => gamification.getOverview(user.keycloakId, true);
    await Promise.all([log(2), log(2)]);
    expect(await fx.xp(user.id, `habit:${habit.id}:${day}`)).toHaveLength(1);
    await Promise.all([overview(), overview()]);
    expect(await fx.xp(user.id, `challenge:${day}`)).toHaveLength(1);
    await Promise.all([log(1), log(1)]);
    await Promise.all([overview(), overview()]);
    expect(await fx.xp(user.id, `habit:${habit.id}:${day}`)).toEqual([]);
    expect(await fx.xp(user.id, `challenge:${day}`)).toEqual([]);
    expect(await fx.db.dailyChallenge.findUniqueOrThrow({ where: { userId_date: { userId: user.id, date } } }))
      .toMatchObject({ completedAt: null });
  });
});
