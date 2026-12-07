import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import {
  WhatsAppMetaService,
  type IncomingMessage,
} from './whatsapp-meta.service.js';
import { WhatsAppService } from './whatsapp.service.js';
import { WhatsAppLinkService } from './whatsapp-link.service.js';

const phone = '5511999999999';
const testNumber = '15550001111';
const accountId = '6a37a7e6-f5d6-45da-9d7c-a74cf45d8c86';
const conversationId = '316ebc6c-d741-46f8-bf62-fd090162c003';
const suggestionId = 'c79446cc-b2ae-4bef-839c-c2c0f14e2ea0';
const settings = {
  WHATSAPP_ENABLED: 'true',
  WHATSAPP_TEST_NUMBER: testNumber,
  WHATSAPP_TEST_RECIPIENTS: phone,
  WHATSAPP_GRAPH_API_VERSION: 'v25.0',
  WHATSAPP_PHONE_NUMBER_ID: '123',
  WHATSAPP_BUSINESS_ACCOUNT_ID: '456',
  WHATSAPP_APP_SECRET: 'test-secret',
  WHATSAPP_ACCESS_TOKEN: 'test-token',
  WHATSAPP_VERIFY_TOKEN: 'test-verify',
};

function incoming(
  text: string,
  id = 'received',
  button = false,
): IncomingMessage {
  return { id, phone, text, button, sentAt: Date.now() };
}
function fixture(linked: boolean, overrides: Record<string, string> = {}) {
  type FakeRow = {
    providerId: string; status: string; payload: unknown; response?: unknown;
    attempts: number; replyIndex: number; sendAttempts: number; availableAt: Date;
  };
  const rows = new Map<string, FakeRow>();
  const account = {
    id: accountId,
    phone,
    conversationId,
    verifiedAt: new Date(0),
    user: { keycloakId: 'subject', timezone: 'America/Sao_Paulo' },
  };
  const prisma = {
    $transaction: (run: (tx: unknown) => Promise<unknown>) => run(prisma),
    whatsAppAccount: {
      findMany: vi.fn(async () => (linked ? [account] : [])),
      findFirst: vi.fn(async () => (linked ? account : null)),
    },
    whatsAppInbound: {
      createMany: vi.fn(
        async ({
          data,
        }: {
          data: { providerId: string; payload: unknown }[];
        }) => {
          let count = 0;
          for (const row of data) {
            if (!rows.has(row.providerId)) {
              rows.set(row.providerId, { ...row, status: 'PENDING', attempts: 0, replyIndex: 0, sendAttempts: 0, availableAt: new Date() });
              count++;
            }
          }
          return { count };
        },
      ),
      findFirst: vi.fn(
        async () =>
          [...rows.values()].find(row => ['PENDING', 'READY'].includes(row.status) && row.availableAt <= new Date()) ?? null,
      ),
      updateMany: vi.fn(async ({ where, data }) => {
        const row = rows.get(where.providerId);
        if (row?.status !== where.status || !row) return { count: 0 };
        for (const key of ['attempts', 'sendAttempts', 'replyIndex'] as const) {
          if (data[key] && typeof data[key] === 'object') data[key] = row[key] + data[key].increment;
        }
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
    whatsAppMessage: { createMany: vi.fn() },
  };
  const meta = new WhatsAppMetaService(
    new ConfigService({ ...settings, ...overrides }),
    {
      $executeRaw: vi.fn().mockResolvedValue(1),
    } as never,
  );
  const send = vi.spyOn(meta, 'send').mockResolvedValue('reply');
  const link = { redeem: vi.fn(async (_phone: string, _hash: string, _sentAt: number,
    checkpoint?: (tx: unknown, account: null) => Promise<void>) => {
      await checkpoint?.(prisma, null);
      return null;
    }) };
  const ai = { sendMessage: vi.fn() };
  const actions = {
    resolve: vi.fn().mockResolvedValue({ status: 'ACCEPTED' }),
  };
  const calendar = { findAll: vi.fn().mockResolvedValue({ days: [] }) };
  const worker = new WhatsAppService(
    prisma as never,
    meta,
    link as never,
    ai as never,
    actions as never,
    calendar as never,
  );
  return { worker, prisma, meta, send, ai, actions, calendar, rows, link };
}

describe('WhatsApp webhook and processing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('requires the signature of the exact original bytes and ignores other Meta numbers', () => {
    const meta = new WhatsAppMetaService(new ConfigService(settings), {
      $executeRaw: vi.fn().mockResolvedValue(1),
    } as never);
    const event = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: '456',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: {
                  phone_number_id: '123',
                  display_phone_number: testNumber,
                },
                messages: [
                  {
                    id: 'signed',
                    from: phone,
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'text',
                    text: { body: 'ajuda' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const raw = Buffer.from(JSON.stringify(event, null, 2));
    const signature =
      'sha256=' + createHmac('sha256', 'test-secret').update(raw).digest('hex');
    expect(() => meta.read(raw, undefined, event)).toThrow();
    expect(() =>
      meta.read(Buffer.from(JSON.stringify(event)), signature, event),
    ).toThrow();
    expect(meta.read(raw, signature, event)).toEqual([
      expect.objectContaining({ id: 'signed', text: 'ajuda' }),
    ]);
    const wrong = structuredClone(event);
    wrong.entry[0].changes[0].value.metadata.display_phone_number = phone;
    const wrongBody = Buffer.from(JSON.stringify(wrong));
    const wrongSignature =
      'sha256=' +
      createHmac('sha256', 'test-secret').update(wrongBody).digest('hex');
    expect(meta.read(wrongBody, wrongSignature, wrong)).toEqual([]);
  });

  it('logs safe, separate reasons and does not discard valid siblings in a signed batch', () => {
    const log = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const meta = new WhatsAppMetaService(
      new ConfigService(settings),
      {} as never,
    );
    const change = (id: string, display: string, payload: object) => ({
      field: 'messages',
      value: {
        metadata: { phone_number_id: id, display_phone_number: display },
        ...payload,
      },
    });
    const inbound = (from: string) => ({
      id: 'private-provider-id',
      from,
      timestamp: String(Math.floor(Date.now() / 1000)),
      type: 'text',
      text: { body: 'vincular 12345678' },
    });
    const legacy = '551199999999';
    const env = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'private-waba-id',
          changes: [change('123', testNumber, { messages: [inbound(phone)] })],
        },
        {
          id: '456',
          changes: [
            { malformed: true },
            change('321', testNumber, { messages: [inbound(phone)] }),
            change('123', phone, { messages: [inbound(phone)] }),
            change('123', testNumber, {
              statuses: [{ id: 'private-status-id' }],
            }),
            change('123', testNumber, {
              messages: [inbound(legacy), inbound(phone)],
            }),
          ],
        },
      ],
    };
    const raw = Buffer.from(JSON.stringify(env));
    const digest =
      'sha256=' + createHmac('sha256', 'test-secret').update(raw).digest('hex');
    expect(meta.read(raw, digest, env)).toHaveLength(2);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'webhook_events',
        entries: 2,
        changes: 6,
        incoming: 5,
        statuses: 1,
        accepted: 2,
        aliasMatches: 1,
        discarded: {
          waba_mismatch: 1,
          phone_number_id_mismatch: 1,
          display_phone_mismatch: 1,
          invalid_change: 1,
          status_only: 1,
        },
      }),
    );
    const output = JSON.stringify(log.mock.calls);
    for (const privateValue of [
      phone,
      legacy,
      testNumber,
      digest,
      '12345678',
      'private-provider-id',
      'private-waba-id',
      'private-status-id',
    ]) {
      expect(output).not.toContain(privateValue);
    }
  });

  it('reports a message with only a business-scoped identity without authorizing it', () => {
    const log = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const meta = new WhatsAppMetaService(
      new ConfigService(settings),
      {} as never,
    );
    const event = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: '456',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: {
                  phone_number_id: '123',
                  display_phone_number: testNumber,
                },
                messages: [
                  {
                    from_user_id: 'private-business-scoped-id',
                    id: 'test-id',
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'text',
                    text: { body: 'ajuda' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const raw = Buffer.from(JSON.stringify(event));
    const signature =
      'sha256=' + createHmac('sha256', 'test-secret').update(raw).digest('hex');
    expect(meta.read(raw, signature, event)).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'webhook_events',
        incoming: 1,
        accepted: 0,
        discarded: { sender_phone_unavailable: 1 },
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain(
      'private-business-scoped-id',
    );
  });

  it('resolves the Brazilian alias without extra configuration and preserves the Graph destination', async () => {
    const legacy = '551199999999';
    const { worker, meta, send, link } = fixture(false);
    expect(meta.recipient(`+${phone}`)).toBe(phone);
    expect(meta.recipient(legacy)).toBe(phone);
    expect(meta.recipient('551188888888')).toBeNull();

    const env = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: '456',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: {
                  phone_number_id: '123',
                  display_phone_number: testNumber,
                },
                contacts: [{ wa_id: phone, profile: { name: 'Teste' } }],
                messages: [
                  {
                    id: 'alias-event',
                    from: legacy,
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'text',
                    text: { body: 'vincular 12345678' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const raw = Buffer.from(JSON.stringify(env));
    const digest =
      'sha256=' + createHmac('sha256', 'test-secret').update(raw).digest('hex');
    const parsed = meta.read(raw, digest, env);
    expect(parsed[0]).toMatchObject({ phone, replyTo: legacy });

    await worker.enqueue(parsed);
    await worker.drain();
    worker.onModuleDestroy();
    expect(link.redeem).toHaveBeenCalledExactlyOnceWith(
      phone,
      meta.linkHash(phone, '12345678'),
      expect.any(Number),
      expect.any(Function),
    );
    expect(send).toHaveBeenCalledExactlyOnceWith(
      legacy,
      expect.any(Number),
      expect.objectContaining({ text: expect.any(String) }),
    );
  });

  it('resolves both directions to the authorized spelling and excludes other senders', () => {
    const legacy = '551199999999';
    const short = fixture(false, { WHATSAPP_TEST_RECIPIENTS: legacy }).meta;
    expect(short.recipient(phone)).toBe(legacy);
    expect(short.recipient(legacy)).toBe(legacy);
    expect(short.recipient('551188888888')).toBeNull();

    const fixed = fixture(false, {
      WHATSAPP_TEST_RECIPIENTS: '551122222222',
    }).meta;
    expect(fixed.recipient('5511922222222')).toBeNull();
    const invalidArea = fixture(false, {
      WHATSAPP_TEST_RECIPIENTS: '551099999999',
    }).meta;
    expect(invalidArea.recipient('5510999999999')).toBeNull();
  });

  it('persists the authorized number and hashes the challenge with it when entered without the ninth digit', async () => {
    const { meta } = fixture(false);
    const upsert = vi.fn();
    const tx = {
      $queryRaw: vi.fn(),
      whatsAppAccount: { findUnique: vi.fn().mockResolvedValue(null), upsert },
    };
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue({ id: 'owner' }) },
      $transaction: vi.fn((run: (tx: unknown) => unknown) => run(tx)),
    };
    const link = new WhatsAppLinkService(prisma as never, meta);
    const { code } = await link.generate('subject', '+55 (11) 9999-9999');
    const challenge = {
      linkPhone: phone,
      linkCodeHash: meta.linkHash(phone, code),
    };
    expect(upsert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        create: expect.objectContaining(challenge),
        update: expect.objectContaining(challenge),
      }),
    );
  });

  it('rejects both sides of a collision and leaves unrelated recipients authorized', () => {
    const legacy = '551199999999';
    const other = '5511988888888';
    const { meta } = fixture(false, {
      WHATSAPP_TEST_RECIPIENTS: `${phone},${legacy},${other}`,
    });
    expect(meta.recipient(legacy)).toBeNull();
    expect(meta.recipient(phone)).toBeNull();
    expect(meta.recipient(other)).toBe(other);
  });

  it('blocks an inbound alias of the configured business number', () => {
    const { meta } = fixture(false, { WHATSAPP_TEST_NUMBER: '551199999999' });
    expect(meta.recipient(phone)).toBeNull();
  });

  it('rejects aliases that conflict with an authorized identity or alter a different number', () => {
    const legacy = '551199999999';
    const conflicting = new WhatsAppMetaService(
      new ConfigService({
        ...settings,
        WHATSAPP_TEST_RECIPIENTS: `${phone},${legacy}`,
        WHATSAPP_TEST_RECIPIENT_ALIASES: `${legacy}=${phone}`,
      }),
      {} as never,
    );
    const different = new WhatsAppMetaService(
      new ConfigService({
        ...settings,
        WHATSAPP_TEST_RECIPIENT_ALIASES: `551188888888=${phone}`,
      }),
      {} as never,
    );
    expect(conflicting.available).toBe(false);
    expect(different.available).toBe(false);
  });

  it('runs another drain when the previous pass was still finishing', async () => {
    const { worker, rows, prisma } = fixture(false);
    let finish: (() => void) | undefined;
    prisma.whatsAppInbound.findFirst.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return null;
    });
    const first = worker.drain();
    await vi.waitFor(() => expect(finish).toBeDefined());
    await worker.enqueue([incoming('ajuda')]);
    finish?.();
    await first;
    await vi.waitFor(() => expect(rows.get('received')?.status).toBe('DONE'));
    worker.onModuleDestroy();
  });

  it('logs only numeric Graph error fields and the HTTP status', async () => {
    const { worker } = fixture(false);
    worker.onModuleDestroy();
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const meta = new WhatsAppMetaService(new ConfigService(settings), {
      $executeRaw: vi.fn().mockResolvedValue(1),
    } as never);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: 131030,
              error_subcode: 17,
              message: `do not log ${phone} test-token`,
            },
          }),
          { status: 400 },
        ),
      ),
    );
    await expect(
      meta.send(phone, Date.now(), { text: 'private text' }),
    ).rejects.toThrow();
    expect(warn).toHaveBeenCalledExactlyOnceWith({
      event: 'graph_send',
      result: 'rejected',
      status: 400,
      code: 131030,
      subcode: 17,
    });
  });

  it('does not call the AI or retain message content for an unlinked phone', async () => {
    const { worker, prisma, ai, send, rows } = fixture(false);
    await worker.enqueue([incoming('mensagem privada')]);
    expect(rows.get('received')?.payload).not.toHaveProperty('text');
    await worker.drain();
    worker.onModuleDestroy();
    expect(ai.sendMessage).not.toHaveBeenCalled();
    expect(prisma.whatsAppMessage.createMany).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('deduplicates Meta IDs and scopes confirmation to the current account and conversation', async () => {
    const { worker, actions, ai, send, prisma } = fixture(true);
    const message = incoming(`confirmar:${suggestionId}`, 'decision', true);
    await worker.enqueue([message, message]);
    await worker.drain();
    await worker.enqueue([message]);
    await worker.drain();
    worker.onModuleDestroy();
    expect(actions.resolve).toHaveBeenCalledExactlyOnceWith(
      'subject',
      suggestionId,
      'ACCEPTED',
      { accountId, conversationId },
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(ai.sendMessage).not.toHaveBeenCalled();
    expect(prisma.whatsAppAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: accountId, phone, conversationId, active: true },
      }),
    );
  });

  it('handles agenda and link messages locally and stores only the hash of the code', async () => {
    const { worker, ai, calendar, rows, link } = fixture(true);
    await worker.enqueue([
      incoming('agenda hoje'),
      incoming('vincular 12345678', 'link'),
    ]);
    expect(JSON.stringify(rows.get('link'))).not.toContain('12345678');
    await worker.drain();
    worker.onModuleDestroy();
    expect(calendar.findAll).toHaveBeenCalledTimes(1);
    expect(link.redeem).toHaveBeenCalledTimes(1);
    expect(ai.sendMessage).not.toHaveBeenCalled();
  });

  it('delegates an explicit task to the shared assistant and deduplicates the Meta delivery id', async () => {
    const { worker, send, ai, actions } = fixture(true);
    ai.sendMessage.mockResolvedValue({
      assistantMessage: {
        content: 'Tarefa cadastrada: Revisar.',
        suggestions: [],
      },
    });
    const message = incoming('tarefa: Revisar');
    await worker.enqueue([message, message]);
    await worker.drain();
    await worker.enqueue([message]);
    await worker.drain();
    worker.onModuleDestroy();
    expect(ai.sendMessage).toHaveBeenCalledExactlyOnceWith(
      'subject',
      conversationId,
      'tarefa: Revisar',
      true,
      message.id,
    );
    expect(actions.resolve).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledExactlyOnceWith(phone, expect.any(Number), {
      text: 'Tarefa cadastrada: Revisar.',
    });
  });

  it('drops a queued request after its binding is no longer active', async () => {
    const { worker, prisma, send, ai, actions } = fixture(true);
    await worker.enqueue([
      incoming(`confirmar:${suggestionId}`, 'decision', true),
    ]);
    prisma.whatsAppAccount.findFirst.mockResolvedValueOnce(null);
    await worker.drain();
    worker.onModuleDestroy();
    expect(prisma.whatsAppMessage.createMany).not.toHaveBeenCalled();
    expect(ai.sendMessage).not.toHaveBeenCalled();
    expect(actions.resolve).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('does not call Meta when the local monthly allowance is exhausted', async () => {
    const meta = new WhatsAppMetaService(new ConfigService(settings), {
      $executeRaw: vi.fn().mockResolvedValue(0),
    } as never);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      meta.send(phone, Date.now(), { text: 'Resposta' }),
    ).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends only test-session replies to Meta Cloud API and rejects an expired window', async () => {
    const meta = new WhatsAppMetaService(new ConfigService(settings), {
      $executeRaw: vi.fn().mockResolvedValue(1),
    } as never);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ messages: [{ id: 'out' }] })),
      );
    vi.stubGlobal('fetch', fetchMock);
    await expect(meta.send(phone, 0, { text: 'Vencida' })).resolves.toBeNull();
    await expect(
      meta.send('5511888888888', Date.now(), { text: 'Outro telefone' }),
    ).resolves.toBeNull();
    await expect(
      meta.send(phone, Date.now(), { text: 'Revise', suggestionId }),
    ).resolves.toBe('out');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v25.0/123/messages');
    expect(JSON.parse(request.body)).toMatchObject({
      to: phone,
      type: 'interactive',
      interactive: {
        action: {
          buttons: [
            { reply: { id: `confirmar:${suggestionId}` } },
            { reply: { id: `rejeitar:${suggestionId}` } },
          ],
        },
      },
    });
  });
});
