import { HabitsService } from "../../src/habits/habits.service.js";
import { randomUUID } from 'node:crypto';
import type { CreateFocusSessionDto } from '../../src/focus/dtos/create-focus-session.dto.js';
import { FocusService } from '../../src/focus/focus.service.js';
import { GoalsService } from '../../src/goals/goals.service.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { TasksService } from '../../src/tasks/tasks.service.js';

export function integrationFixtures() {
  const connection = process.env.KRONOS_INTEGRATION_DATABASE_URL;
  const database = process.env.KRONOS_INTEGRATION_DATABASE_NAME;
  if (!connection || !database || connection !== process.env.DATABASE_URL) {
    throw new Error('Run the suite through pnpm test:integration');
  }
  const url = new URL(connection);
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username !== 'kronos_test' ||
    !/^[a-f0-9]{48}$/.test(url.password) ||
    !/^kronos_test_[a-f0-9]{24}$/.test(database) ||
    url.pathname !== `/${database}` ||
    url.search || url.hash
  ) {
    throw new Error('Integration tests require a disposable PostgreSQL database');
  }
  const db = new PrismaService({ datasourceUrl: connection });
  const users: string[] = [];

  beforeAll(async () => {
    const [target] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    if (target?.name !== database) throw new Error('Unexpected integration database');
  });

  afterEach(async () => {
    const ids = users.splice(0);
    if (ids.length) await db.user.deleteMany({ where: { id: { in: ids } } });
  });

  afterAll(() => db.$disconnect());

  return {
    db,
    focus: new FocusService(db),
    goals: new GoalsService(db),
    habits: new HabitsService(db),
    tasks: new TasksService(db),
    async user() {
      const id = randomUUID();
      const user = await db.user.create({
        data: { keycloakId: id, username: randomUUID(), email: `${randomUUID()}@example.test`, name: 'Synthetic user' },
      });
      users.push(user.id);
      return user;
    },
    task(userId: string) {
      return db.task.create({ data: { userId, title: 'Synthetic task' } });
    },
    subtask(taskId: string) {
      return db.subtask.create({ data: { taskId, title: 'Synthetic subtask', position: 0 } });
    },
    async goalWithMilestone(userId: string, taskId?: string) {
      const goal = await db.goal.create({
        data: {
          userId,
          title: 'Synthetic goal',
          milestones: { create: { title: 'Synthetic milestone', position: 0, taskId } },
        },
        include: { milestones: true },
      });
      return { goal, milestone: goal.milestones[0] };
    },
    xp(userId: string, sourceKey?: string) {
      return db.experienceLog.findMany({ where: { userId, sourceKey } });
    },
    async runningSession(keycloakId: string, dto: CreateFocusSessionDto = {
      phase: 'FOCUS', plannedSeconds: 60,
    }) {
      const session = await this.focus.create(keycloakId, dto);
      return this.focus.resume(keycloakId, session.id);
    },
  };
}
