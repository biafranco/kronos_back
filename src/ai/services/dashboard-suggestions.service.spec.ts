import { randomUUID } from 'node:crypto';
import type { AISuggestion } from '@prisma/client';
import { AIService } from '../ai.service.js';
import { DashboardSuggestionsService } from './dashboard-suggestions.service.js';

const taskId = 'f8269dc0-86c7-4d36-b341-45be94442321';
const now = new Date('2030-01-01T12:00:00Z');
const day = 86_400_000;
const future = new Date(now.getTime() + day);
const activeTask = {
  id: taskId,
  title: 'Revisar',
  priority: 'MEDIUM',
  subtasks: [{ title: 'Ler roteiro' }],
};

function suggestion(data: Partial<AISuggestion> = {}): AISuggestion {
  return {
    id: randomUUID(),
    userId: 'owner',
    type: 'CREATE_ACTIVITY',
    taskId: null,
    title: 'Sugestão',
    reason: 'Ajuda a rotina',
    payload: { kind: 'task', title: 'Estudar' },
    evidence: null,
    status: 'PENDING',
    createdAt: now,
    updatedAt: now,
    resolvedAt: null,
    expiresAt: future,
    messageId: null,
    ...data,
  };
}

function fixture(rows: AISuggestion[] = []) {
  let leased = false;
  const createManyAndReturn = vi.fn(
    async ({ data }: { data: Partial<AISuggestion>[] }) => {
      const created = data.map((value) => suggestion(value));
      rows.push(...created);
      return created;
    },
  );
  type Where = {
    userId: string;
    status?: string;
    expiresAt?: { gt: Date };
    OR?: { status: string; resolvedAt?: { gte: Date } }[];
  };
  const db = {
    $executeRaw: vi.fn(async () => {
      if (leased) return 0;
      leased = true;
      return 1;
    }),
    aIRateLimit: {
      updateMany: vi.fn(async ({ data }: { data: { window?: number } }) => {
        if (data.window === 0) leased = false;
        return { count: 1 };
      }),
    },
    aISuggestion: {
      findMany: vi.fn(async ({ where }: { where: Where }) =>
        rows.filter(
          (row) =>
            row.userId === where.userId &&
            (where.OR
              ? where.OR.some(
                  (rule) =>
                    row.status === rule.status &&
                    (!rule.resolvedAt ||
                      (row.resolvedAt !== null &&
                        row.resolvedAt >= rule.resolvedAt.gte)),
                )
              : row.status === where.status &&
                row.expiresAt !== null &&
                row.expiresAt > where.expiresAt!.gt),
        ),
      ),
      createManyAndReturn,
    },
    task: { findMany: vi.fn(async () => [activeTask]) },
    habit: { findMany: vi.fn(async () => []) },
    goal: { findMany: vi.fn(async () => []) },
    event: { findMany: vi.fn(async () => []) },
    calendarEntry: { findMany: vi.fn(async () => []) },
  };
  const prisma = Object.assign(db, {
    $transaction: vi.fn(async (run: (tx: typeof db) => unknown) => run(db)),
  });
  const dashboard = new DashboardSuggestionsService(prisma as never);
  const context = {
    getEnabledUser: vi.fn(async () => ({
      id: 'owner',
      timezone: 'America/Sao_Paulo',
    })),
    buildContext: vi.fn(async () => ({
      userId: 'owner',
      data: {
        tasks: [activeTask],
        events: [],
        calendarEntries: [],
        habits: [],
        goals: [],
      },
    })),
  };
  const llm = { generate: vi.fn() };
  const quota = { consume: vi.fn() };
  const service = new AIService(
    prisma as never,
    llm as never,
    context as never,
    quota as never,
    dashboard,
    {} as never,
  );
  return { dashboard, db, llm, quota, service, createManyAndReturn };
}

describe('Dashboard suggestions', () => {
  beforeEach(() => vi.useFakeTimers().setSystemTime(now));
  afterEach(() => vi.useRealTimers());

  it('shows up to three unique valid actions and leaves historical rows untouched', async () => {
    const priority = {
      type: 'PRIORITIZATION' as const,
      taskId,
      payload: { priority: 'HIGH' },
    };
    const visible = [
      suggestion(priority),
      suggestion({ payload: { kind: 'goal', title: 'Publicar' } }),
      suggestion({ payload: { kind: 'task', title: 'Ler' } }),
    ];
    const rows = [
      suggestion({ expiresAt: now }),
      suggestion({ expiresAt: null }),
      suggestion({ payload: { kind: 'task' } }),
      suggestion({ ...priority, userId: 'other' }),
      suggestion({ ...priority, taskId: randomUUID() }),
      suggestion({ ...priority, payload: { priority: 'MEDIUM' } }),
      suggestion({
        type: 'DECOMPOSITION',
        taskId,
        payload: { subtasks: [{ title: ' LER  ROTEÍRO! ' }] },
      }),
      visible[0],
      suggestion({ ...priority, title: 'Priorize de outro jeito' }),
      visible[1],
      suggestion({ payload: { kind: 'goal', title: 'PUBLICÁR!' } }),
      visible[2],
      suggestion({ payload: { kind: 'task', title: 'Projeto futuro' } }),
    ];
    const { service, llm, quota, createManyAndReturn, db } = fixture(rows);

    expect(
      (await service.listDashboardSuggestions('subject')).map((row) => row.id),
    ).toEqual(visible.map((row) => row.id));
    expect(
      (await service.generateDashboardSuggestions('subject')).map(
        (row) => row.id,
      ),
    ).toEqual(visible.map((row) => row.id));
    expect(db.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: 'owner',
          archivedAt: null,
          status: { in: ['PENDING', 'IN_PROGRESS'] },
        },
      }),
    );
    expect(llm.generate).not.toHaveBeenCalled();
    expect(quota.consume).not.toHaveBeenCalled();
    expect(createManyAndReturn).not.toHaveBeenCalled();
  });

  it('suppresses equivalent rejections for seven days and equivalent accepted actions', async () => {
    const recent = suggestion({
      status: 'REJECTED',
      resolvedAt: new Date(now.getTime() - 7 * day),
    });
    const old = suggestion({
      status: 'REJECTED',
      resolvedAt: new Date(now.getTime() - 7 * day - 1),
      payload: { kind: 'task', title: 'Antiga' },
    });
    const accepted = suggestion({
      status: 'ACCEPTED',
      type: 'PRIORITIZATION',
      taskId,
      payload: { priority: 'HIGH' },
    });
    const visible = suggestion({ payload: old.payload });
    const { service } = fixture([
      recent,
      old,
      accepted,
      visible,
      suggestion({
        title: 'Nome novo no cartão',
        payload: { kind: 'task', title: ' ESTUDÁR! ', estimatedMinutes: 40 },
      }),
      suggestion({
        type: 'PRIORITIZATION',
        taskId,
        title: 'Outra frase',
        payload: accepted.payload,
      }),
    ]);
    expect(
      (await service.listDashboardSuggestions('subject')).map((row) => row.id),
    ).toEqual([visible.id]);
  });

  it('compares agenda actions independently of block order and representation of the instant', async () => {
    const block = {
      taskId,
      startsAt: '2030-01-02T12:00:00Z',
      endsAt: '2030-01-02T13:00:00Z',
    };
    const second = {
      taskId,
      startsAt: '2030-01-02T14:00:00Z',
      endsAt: '2030-01-02T15:00:00Z',
    };
    const plan = suggestion({
      type: 'DAILY_PLAN',
      payload: { blocks: [block, second] },
    });
    const { service } = fixture([
      plan,
      suggestion({
        type: 'WEEKLY_PLAN',
        payload: {
          blocks: [second, { ...block, startsAt: '2030-01-02T09:00:00-03:00' }],
        },
      }),
    ]);
    expect(
      (await service.listDashboardSuggestions('subject')).map((row) => row.id),
    ).toEqual([plan.id]);
  });

  it('claims one concurrent generation, asks for free slots, skips invalid payloads and caps publication', async () => {
    const existing = suggestion();
    const { service, llm, quota, createManyAndReturn } = fixture([existing]);
    const make = (payload: unknown) => ({
      type: 'CREATE_ACTIVITY',
      taskId: null,
      title: 'Novo',
      reason: 'Ajuda',
      payload,
    });
    let complete!: (response: string) => void;
    llm.generate.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          complete = resolve;
        }),
    );
    const first = service.generateDashboardSuggestions('subject');
    await vi.waitFor(() => expect(llm.generate).toHaveBeenCalledTimes(1));
    const concurrent = await service.generateDashboardSuggestions('subject');
    expect(concurrent.map((row) => row.id)).toEqual([existing.id]);
    expect(quota.consume).toHaveBeenCalledExactlyOnceWith('owner', true);
    expect(llm.generate.mock.calls[0][0].at(-1).content).toContain(
      'no máximo 2',
    );
    complete(
      JSON.stringify({
        content: 'Propostas',
        suggestions: [
          make({ kind: 'task' }),
          make({ kind: 'task', title: 'Estudár!' }),
          make({ kind: 'task', title: 'Escrever' }),
          make({ kind: 'goal', title: 'Entregar' }),
          make({ kind: 'task', title: 'Excedente' }),
        ],
      }),
    );
    expect(await first).toHaveLength(3);
    expect(createManyAndReturn).toHaveBeenCalledExactlyOnceWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          payload: { kind: 'task', title: 'Escrever' },
        }),
        expect.objectContaining({
          payload: { kind: 'goal', title: 'Entregar' },
        }),
      ]),
    });
    expect(createManyAndReturn.mock.calls[0][0].data).toHaveLength(2);
  });

  it('rechecks current slots and resource status after generation', async () => {
    const rows = [suggestion()];
    const { dashboard, db, createManyAndReturn } = fixture(rows);
    const lease = (await dashboard.claim('owner'))!;
    rows.push(suggestion({ payload: { kind: 'goal', title: 'Nova' } }));
    db.task.findMany.mockResolvedValue([]);
    const suggestions = await dashboard.publish(
      'owner',
      'America/Sao_Paulo',
      lease,
      [
        {
          userId: 'owner',
          type: 'PRIORITIZATION',
          title: 'Alterar',
          reason: 'Ajuda',
          taskId,
          payload: { priority: 'HIGH' },
        },
        {
          userId: 'owner',
          type: 'CREATE_ACTIVITY',
          title: 'Criar',
          reason: 'Ajuda',
          payload: { kind: 'task', title: 'Outra' },
          expiresAt: future,
        },
        {
          userId: 'owner',
          type: 'CREATE_ACTIVITY',
          title: 'Criar',
          reason: 'Ajuda',
          payload: { kind: 'task', title: 'Mais uma' },
          expiresAt: future,
        },
      ],
    );
    expect(suggestions).toHaveLength(3);
    expect(createManyAndReturn.mock.calls[0][0].data).toHaveLength(1);
    expect(createManyAndReturn.mock.calls[0][0].data[0].payload).toEqual({
      kind: 'task',
      title: 'Outra',
    });
  });
});
