import { createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { WhatsAppMetaService } from '../src/whatsapp/whatsapp-meta.service.js';
import { WhatsAppService } from '../src/whatsapp/whatsapp.service.js';
import { Test } from '@nestjs/testing';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { configureHttp } from '../src/configure-http.js';
import { AppModule } from '../src/app.module.js';
import { AuthService } from '../src/auth/auth.service.js';
import { LLMService } from '../src/ai/services/llm.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

describe('AppController (e2e)', () => {
  let app: NestFastifyApplication;
  const enqueue = vi.fn();

  const meta = new WhatsAppMetaService(
    new ConfigService({
      WHATSAPP_ENABLED: 'true',
      WHATSAPP_GRAPH_API_VERSION: 'v25.0',
      WHATSAPP_BUSINESS_ACCOUNT_ID: '456',
      WHATSAPP_PHONE_NUMBER_ID: '123',
      WHATSAPP_TEST_NUMBER: '15550001111',
      WHATSAPP_TEST_RECIPIENTS: '5511999999999',
      WHATSAPP_ACCESS_TOKEN: 'fake-token',
      WHATSAPP_APP_SECRET: 'fake-app-secret',
      WHATSAPP_VERIFY_TOKEN: 'fake-verify',
    }),
    {} as never,
  );

  beforeEach(async () => {
    enqueue.mockReset();
    // These HTTP smoke tests do not need external services.
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(AuthService)
      .useValue({})
      .overrideProvider(LLMService)
      .useValue({})
      .overrideProvider(WhatsAppMetaService)
      .useValue(meta)
      .overrideProvider(WhatsAppService)
      .useValue({ enqueue })
      .compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
      { rawBody: true },
    );
    configureHttp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  it('serves GET /api', async () => {
    const response = await app.inject({ method: 'GET', url: '/api' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('Hello World!');
  });

  it('requires authentication before accepting a suggestion', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/ai/suggestions/1b251941-e83b-49f3-a354-af5ddc67cf80/accept',
    });
    expect(response.statusCode).toBe(401);
  });

  it('returns the webhook challenge as plain text and rejects a different verification token', async () => {
    const url = '/api/whatsapp/webhook?hub.mode=subscribe&hub.challenge=123';
    const valid = await app.inject({
      method: 'GET',
      url: url + '&hub.verify_token=fake-verify',
    });
    expect(valid.statusCode).toBe(200);
    expect(valid.body).toBe('123');
    expect(valid.headers['content-type']).toContain('text/plain');
    expect(
      (
        await app.inject({
          method: 'GET',
          url: url + '&hub.verify_token=wrong',
        })
      ).statusCode,
    ).toBe(403);
  });

  it('verifies the original Fastify request bytes before enqueuing', async () => {
    const raw = JSON.stringify(
      {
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
                    display_phone_number: '15550001111',
                  },
                  messages: [
                    {
                      from: '5511999999999',
                      id: 'test-message',
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: 'text',
                      text: { body: 'agenda hoje' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      null,
      2,
    );
    const signature =
      'sha256=' +
      createHmac('sha256', 'fake-app-secret').update(raw).digest('hex');
    const request = {
      method: 'POST' as const,
      url: '/api/whatsapp/webhook',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': signature,
      },
    };
    expect(
      (await app.inject({ ...request, payload: raw + ' ' })).statusCode,
    ).toBe(403);
    expect(enqueue).not.toHaveBeenCalled();
    expect((await app.inject({ ...request, payload: raw })).statusCode).toBe(
      200,
    );
    expect(enqueue).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ id: 'test-message', text: 'agenda hoje' }),
    ]);
  });

  it('protects connection, code, unlink and history endpoints', async () => {
    const routes = [
      ['GET', '/api/whatsapp/connection'],
      ['POST', '/api/whatsapp/connection/code'],
      ['DELETE', '/api/whatsapp/connection'],
      ['GET', '/api/whatsapp/history'],
    ] as const;
    for (const [method, url] of routes) {
      expect((await app.inject({ method, url })).statusCode).toBe(401);
    }
  });

  afterEach(async () => {
    await app?.close();
  });
});
