import { ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ConflictException } from '@nestjs/common';
import { AIService } from './ai.service.js';

function fixture() {
  const conversation = {
    id: 'conversation',
    title: 'Nova conversa',
    messages: [],
  };
  const rows = new Map<
    string,
    {
      id: string;
      role: string;
      content: string;
      createdAt: Date;
      suggestions: unknown[];
    }
  >();
  let serial: Promise<unknown> = Promise.resolve();
  const db = {
    aIConversation: {
      findFirst: vi.fn().mockResolvedValue(conversation),
      update: vi.fn(),
    },
    aIMessage: {
      findUnique: vi.fn(({ where }) =>
        Promise.resolve(rows.get(where.id) ?? null),
      ),
      create: vi.fn(({ data }) => {
        const { id } = data;
        if (rows.has(id))
          throw new Prisma.PrismaClientKnownRequestError('duplicate', {
            code: 'P2002',
            clientVersion: 'test',
          });
        const row = {
          ...data,
          createdAt: data.createdAt ?? new Date(),
          suggestions: data.suggestions?.create ?? [],
        };
        rows.set(id, row);
        return Promise.resolve(row);
      }),
    },
  };
  const prisma = {
    ...db,
    $transaction: vi.fn((run: (client: typeof db) => Promise<unknown>) => {
      const promise = serial.then(() => run(db));
      serial = promise.catch(() => undefined);
      return promise;
    }),
  };
  const context = {
    getEnabledUser: vi
      .fn()
      .mockResolvedValue({ id: 'owner', timezone: 'America/Sao_Paulo' }),
    buildContext: vi.fn().mockResolvedValue({
      userId: 'owner',
      data: {
        tasks: [],
        events: [],
        calendarEntries: [],
        habits: [],
        goals: [],
      },
    }),
  };
  const llm = { generate: vi.fn() };
  const quota = {
    consume: vi.fn(),
    withConversationLease: (_id: string, run: () => Promise<unknown>) => run(),
  };
  const actions = {
    createExplicit: vi
      .fn()
      .mockResolvedValue(['A agenda ultrapassa a capacidade diária.']),
  };
  const service = new AIService(
    prisma as never,
    llm as never,
    context as never,
    quota as never,
    {} as never,
    actions as never,
  );
  return { service, actions, llm, quota, db, rows };
}

describe('AIService.sendMessage', () => {
  it.each([
    [false, 'MANUAL'],
    [true, 'WHATSAPP'],
  ] as const)(
    'registers explicit activities through domain actions and avoids the model when WhatsApp is %s',
    async (whatsapp, origin) => {
      const { service, actions, llm, quota, db } = fixture();
      const request = 'delivery-key';
      const send = () =>
        service.sendMessage(
          'subject',
          'conversation',
          'Crie uma tarefa para estudar amanhã.',
          whatsapp,
          request,
        );
      const [first, second] = await Promise.all([send(), send()]);
      expect(first.assistantMessage.content).toContain(
        'Tarefa cadastrada: estudar.',
      );
      expect(first.assistantMessage.content).toContain('capacidade diária');
      expect(first.assistantMessage.suggestions).toEqual([]);
      expect(second.assistantMessage.id).toBe(first.assistantMessage.id);
      expect(actions.createExplicit).toHaveBeenCalledExactlyOnceWith(
        db,
        'subject',
        expect.objectContaining({ id: 'owner' }),
        expect.objectContaining({ kind: 'task', title: 'estudar' }),
        origin,
      );
      expect(llm.generate).not.toHaveBeenCalled();
      expect(quota.consume).not.toHaveBeenCalled();
      await expect(
        service.sendMessage(
          'subject',
          'conversation',
          'Tarefa: outra',
          whatsapp,
          request,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    },
  );

  it('asks for the minimum information and never lets the model authorize a creation', async () => {
    const { service, actions, llm } = fixture();
    const ambiguous = await service.sendMessage(
      'subject',
      'conversation',
      'Marque uma consulta às 14h',
      false,
      'unclear',
    );
    expect(ambiguous.assistantMessage.content).toContain('informe a data');
    expect(ambiguous.assistantMessage.suggestions).toEqual([]);
    expect(llm.generate).not.toHaveBeenCalled();

    llm.generate.mockResolvedValue(
      JSON.stringify({
        content: 'Tenho uma proposta',
        suggestions: [
          {
            type: 'CREATE_ACTIVITY',
            title: 'Criar tarefa',
            reason: 'Organizar',
            taskId: null,
            payload: { kind: 'task', title: 'Ler' },
          },
        ],
      }),
    );
    const suggested = await service.sendMessage(
      'subject',
      'conversation',
      'Sugira algo para meu dia',
      false,
      'suggestion',
    );
    expect(suggested.assistantMessage.suggestions).toHaveLength(1);
    expect(actions.createExplicit).not.toHaveBeenCalled();
  });
});

it.each([
  ['resposta inválida', () => Promise.resolve('not-json'), 502],
  [
    'Router indisponível',
    () => Promise.reject(new ServiceUnavailableException()),
    503,
  ],
] as const)(
  'preserva conversa e atividades após %s',
  async (_scenario, provider, status) => {
    const { service, actions, llm, rows } = fixture();
    llm.generate.mockImplementation(provider);
    await expect(
      service.sendMessage(
        'subject',
        'conversation',
        'Sugira algo',
        false,
        'failed',
      ),
    ).rejects.toMatchObject({ status });
    expect(rows.size).toBe(0);
    expect(actions.createExplicit).not.toHaveBeenCalled();
  },
);
