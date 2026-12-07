import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DateTime, Settings } from 'luxon';
import { CalendarService } from '../../calendar/calendar.service.js';
import { analyzeDay } from '../../calendar/calendar.utils.js';
import type { CalendarItem } from '../../calendar/calendar.types.js';
import { AIActionService } from './ai-action.service.js';

const taskId = 'd972e759-5b06-4d6a-b8e1-6daf845013b9';
const start = '2030-01-02T10:00:00-03:00';
const end = '2030-01-02T11:00:00-03:00';
const now = Date.parse('2030-01-01T00:00:00Z');

function fixture(suggestion: Record<string, unknown> | null) {
  const stored = suggestion && {
    status: 'PENDING',
    expiresAt: null,
    evidence: null,
    ...suggestion,
  };
  const tx = {
    user: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'owner',
        timezone: 'America/Sao_Paulo',
        preferences: { aiEnabled: true, dailyAvailabilityMinutes: 90 },
      }),
    },
    aISuggestion: {
      findUnique: vi.fn().mockImplementation(async () => stored),
      update: vi
        .fn()
        .mockImplementation(async ({ data }) => Object.assign(stored!, data)),
    },
    whatsAppAccount: { findFirst: vi.fn().mockResolvedValue({ id: 'linked' }) },
    task: { findFirst: vi.fn().mockResolvedValue({ id: taskId }) },
  };
  const prisma = {
    $transaction: vi.fn().mockImplementation(async (callback) => callback(tx)),
  };
  const tasks = { update: vi.fn(), createSubtask: vi.fn(), create: vi.fn() };
  const events = { create: vi.fn().mockResolvedValue({ id: 'created' }) };
  const calendar = Object.assign(new CalendarService(prisma as never), {
    createEntry: vi.fn().mockResolvedValue({ id: 'created' }),
    findAll: vi.fn(),
  });

  const service = new AIActionService(
    prisma as never,
    tasks as never,
    {} as never,
    {} as never,
    events as never,
    calendar as never,
  );
  return { service, prisma, tx, tasks, events, calendar };
}

function item(id: string, startsAt: string, endsAt: string): CalendarItem {
  return {
    id,
    startsAt,
    endsAt,
    date: '2030-01-02',
    entityId: taskId,
    title: id,
    description: null,
    type: 'task',
    origin: 'MANUAL',
    revision: 0,
    source: 'ENTRY',
    allDay: false,
    completed: false,
    categoryId: null,
    durationMinutes: 60,
    conflict: false,
    conflictIds: [],
  };
}

describe('AIActionService', () => {
  beforeEach(() => {
    Settings.now = () => now;
  });
  afterEach(() => {
    Settings.now = Date.now;
  });

  it('executes confirmed decomposition once and scopes lookups to the owner', async () => {
    const steps = [
      { title: 'Revisar o roteiro' },
      { title: 'Preparar os slides', estimatedMinutes: 30 },
    ];
    const { service, tx, tasks } = fixture({
      type: 'DECOMPOSITION',
      taskId,
      payload: { subtasks: steps },
    });

    await expect(
      service.resolve('subject', 'id', 'ACCEPTED'),
    ).resolves.toMatchObject({ status: 'ACCEPTED' });
    await expect(
      service.resolve('subject', 'id', 'ACCEPTED'),
    ).resolves.toMatchObject({ status: 'ACCEPTED' });
    await expect(
      service.resolve('subject', 'id', 'REJECTED'),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(tx.aISuggestion.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'id', userId: 'owner' },
      }),
    );
    expect(tasks.createSubtask).toHaveBeenCalledTimes(2);
    expect(tasks.createSubtask).toHaveBeenNthCalledWith(
      1,
      'subject',
      taskId,
      steps[0],
      tx,
      'MANUAL',
    );
    expect(tasks.createSubtask).toHaveBeenNthCalledWith(
      2,
      'subject',
      taskId,
      steps[1],
      tx,
      'MANUAL',
    );
    expect(tx.aISuggestion.update).toHaveBeenCalledTimes(1);
  });

  it('scopes WhatsApp decisions to the active conversation and creates with WhatsApp origin once', async () => {
    const { service, tx, tasks } = fixture({
      type: 'CREATE_ACTIVITY',
      taskId: null,
      payload: { kind: 'task', title: 'Revisar' },
      message: { conversation: { origin: 'WHATSAPP' } },
    });
    const session = { accountId: 'linked', conversationId: 'whatsapp-thread' };
    await service.resolve('subject', 'id', 'ACCEPTED', session);
    await service.resolve('subject', 'id', 'ACCEPTED', session);
    expect(tx.whatsAppAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'linked',
          active: true,
          userId: 'owner',
          conversationId: 'whatsapp-thread',
        },
      }),
    );
    expect(tx.aISuggestion.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'id',
          userId: 'owner',
          message: { conversationId: 'whatsapp-thread' },
        },
      }),
    );
    expect(tasks.create).toHaveBeenCalledExactlyOnceWith(
      'subject',
      { title: 'Revisar' },
      tx,
      'WHATSAPP',
    );
    tx.whatsAppAccount.findFirst.mockResolvedValue(null);
    await expect(
      service.resolve('subject', 'id', 'ACCEPTED', session),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects an unknown suggestion or invalid payload without calling domain services', async () => {
    const unknown = fixture(null);
    await expect(
      unknown.service.resolve('subject', 'id', 'ACCEPTED'),
    ).rejects.toBeInstanceOf(NotFoundException);

    const invalid = fixture({
      type: 'PRIORITIZATION',
      taskId,
      payload: { priority: 'HIGH', title: 'Injected field' },
    });
    await expect(
      invalid.service.resolve('subject', 'id', 'ACCEPTED'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(invalid.tasks.update).not.toHaveBeenCalled();
    expect(invalid.tx.aISuggestion.update).not.toHaveBeenCalled();
  });

  it('rejects and expires suggestions without applying actions', async () => {
    const suggestion = {
      type: 'PRIORITIZATION',
      taskId,
      payload: { priority: 'HIGH' },
    };
    const rejected = fixture(suggestion);
    await expect(
      rejected.service.resolve('subject', 'id', 'REJECTED'),
    ).resolves.toMatchObject({ status: 'REJECTED' });
    expect(rejected.tasks.update).not.toHaveBeenCalled();

    const expired = fixture({ ...suggestion, expiresAt: new Date(0) });
    await expect(
      expired.service.resolve('subject', 'id', 'ACCEPTED'),
    ).resolves.toMatchObject({ status: 'EXPIRED' });
    expect(expired.tasks.update).not.toHaveBeenCalled();
  });

  it('records a real appointment with both overlap and capacity warnings', async () => {
    const { service, tx, events, calendar } = fixture(null);
    const user = {
      id: 'owner',
      timezone: 'America/Sao_Paulo',
      preferences: { dailyAvailabilityMinutes: 30 },
    };
    calendar.findAll.mockResolvedValue({
      days: [
        analyzeDay(
          '2030-01-02',
          [
            item('event:created', start, end),
            item(
              'event:existing',
              '2030-01-02T10:30:00-03:00',
              '2030-01-02T11:30:00-03:00',
            ),
          ],
          30,
          user.timezone,
        ),
      ],
    });
    await expect(
      service.createExplicit(
        tx as never,
        'subject',
        user,
        {
          kind: 'event',
          title: 'Dentista',
          startsAt: start,
          endsAt: end,
        },
        'WHATSAPP',
      ),
    ).resolves.toEqual([
      'Há sobreposição de horários em 02/01/2030.',
      'A agenda ultrapassa a capacidade diária em 02/01/2030.',
    ]);
    expect(events.create).toHaveBeenCalledExactlyOnceWith(
      'subject',
      {
        title: 'Dentista',
        startsAt: start,
        endsAt: end,
      },
      tx,
      'WHATSAPP',
    );
  });

  it.each([
    ['sobreposição', '2030-01-02T10:30:00-03:00', '2030-01-02T11:30:00-03:00'],
    [
      'capacidade diária',
      '2030-01-02T11:00:00-03:00',
      '2030-01-02T12:00:00-03:00',
    ],
  ])(
    'accepts the plan and warns about %s',
    async (reason, existingStart, existingEnd) => {
      const block = { taskId, startsAt: start, endsAt: end };
      const { service, prisma, calendar, tx } = fixture({
        type: 'DAILY_PLAN',
        taskId: null,
        payload: { blocks: [block] },
      });
      calendar.findAll.mockResolvedValue({
        days: [
          analyzeDay(
            '2030-01-02',
            [
              item('entry:created', start, end),
              item('entry:existing', existingStart, existingEnd),
            ],
            null,
            'America/Sao_Paulo',
          ),
        ],
      });

      await expect(
        service.resolve('subject', 'id', 'ACCEPTED'),
      ).resolves.toMatchObject({
        status: 'ACCEPTED',
        evidence: {
          warnings: expect.arrayContaining([expect.stringContaining(reason)]),
        },
      });
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'Serializable',
      });
      expect(calendar.createEntry).toHaveBeenCalledWith(
        'subject',
        block,
        tx,
        'AI',
      );
      expect(calendar.findAll).toHaveBeenCalledWith(
        'subject',
        { from: '2030-01-02', to: '2030-01-02' },
        tx,
      );
      expect(tx.aISuggestion.update).toHaveBeenCalledTimes(1);
    },
  );

  it('retries a serialization failure and uses the committed suggestion result', async () => {
    const { service, prisma, tx, tasks } = fixture({ status: 'ACCEPTED' });
    prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Retry', {
        code: 'P2034',
        clientVersion: 'test',
      }),
    );

    await expect(
      service.resolve('subject', 'id', 'ACCEPTED'),
    ).resolves.toMatchObject({ status: 'ACCEPTED' });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(tx.aISuggestion.update).not.toHaveBeenCalled();
    expect(tasks.update).not.toHaveBeenCalled();
  });

  it('rejects daily blocks spanning multiple local dates', async () => {
    const block = {
      taskId,
      startsAt: start,
      endsAt: DateTime.fromISO(end).plus({ days: 1 }).toISO(),
    };
    const { service, calendar } = fixture({
      type: 'DAILY_PLAN',
      taskId: null,
      payload: { blocks: [block] },
    });
    await expect(
      service.resolve('subject', 'id', 'ACCEPTED'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(calendar.createEntry).not.toHaveBeenCalled();
  });
});
