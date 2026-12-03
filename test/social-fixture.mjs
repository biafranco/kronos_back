import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
const require = createRequire(process.cwd() + '/package.json');
const { PrismaClient } = require('@prisma/client');
const { Test } = require('@nestjs/testing');
const { FastifyAdapter } = require('@nestjs/platform-fastify');
const { ValidationPipe, UnauthorizedException } = require('@nestjs/common');
const root = pathToFileURL(process.cwd() + '/dist/');
const load = async (path, name) =>
  (await import(new URL(path + '.js', root)))[name];
const [
  AppModule,
  PrismaService,
  AuthService,
  LLMService,
  WhatsAppMetaService,
  UsersService,
] = await Promise.all([
  load('app.module', 'AppModule'),
  load('prisma/prisma.service', 'PrismaService'),
  load('auth/auth.service', 'AuthService'),
  load('ai/services/llm.service', 'LLMService'),
  load('whatsapp/whatsapp-meta.service', 'WhatsAppMetaService'),
  load('users/users.service', 'UsersService'),
]);
const target = new URL(process.env.DATABASE_URL);
assert.ok(
  process.env.SOCIAL_TEST_DB_HOST &&
    target.hostname === process.env.SOCIAL_TEST_DB_HOST &&
    process.env.SOCIAL_TEST_DB_NAME &&
    decodeURIComponent(target.pathname.slice(1)) ===
      process.env.SOCIAL_TEST_DB_NAME &&
    (target.searchParams.get('schema') ?? 'public') ===
      (process.env.SOCIAL_TEST_DB_SCHEMA ?? 'public'),
  'Unexpected database target',
);
assert.ok(process.argv[2], 'A temporary fixture file path is required');
const db = new PrismaClient();
const rollback = Symbol();
const prefix = 'social-qa-' + Date.now();
const identity = Object.fromEntries(
  ['owner', 'friend', 'guest'].map((key) => [
    key,
    {
      sub: prefix + '-' + key,
      preferred_username: prefix + '-' + key,
      name: prefix + '-' + key,
      email: prefix + '-' + key + '@example.invalid',
    },
  ]),
);
try {
  await db.$transaction(
    async (tx) => {
      const scoped = new Proxy(tx, {
        get(target, name, receiver) {
          if (name !== '$transaction')
            return Reflect.get(target, name, receiver);
          return async (run) => {
            await tx.$executeRaw`SAVEPOINT social_test`;
            try {
              const value = await run(tx);
              await tx.$executeRaw`RELEASE SAVEPOINT social_test`;
              return value;
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT social_test`;
              await tx.$executeRaw`RELEASE SAVEPOINT social_test`;
              throw error;
            }
          };
        },
      });
      const module = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(PrismaService)
        .useValue(scoped)
        .overrideProvider(AuthService)
        .useValue({
          validateToken: (token) => {
            if (!Object.hasOwn(identity, token))
              throw new UnauthorizedException();
            return identity[token];
          },
        })
        .overrideProvider(LLMService)
        .useValue({})
        .overrideProvider(WhatsAppMetaService)
        .useValue({ available: false })
        .compile();
      const app = module.createNestApplication(new FastifyAdapter());
      app.setGlobalPrefix('api');
      app.useGlobalPipes(
        new ValidationPipe({
          whitelist: true,
          forbidNonWhitelisted: true,
          transform: true,
        }),
      );
      let fixtureGroup;
      try {
        const users = module.get(UsersService);
        const entries = [];
        for (const [key, token] of Object.entries(identity)) {
          const person = await users.syncUser(token);
          entries.push([
            key,
            {
              id: person.id,
              name: person.name,
              username: person.username,
              email: token.email,
              timezone: person.timezone,
            },
          ]);
        }
        const people = Object.fromEntries(entries);
        // Only the guest has a fixture history; owner and friend start with no social records.
        fixtureGroup = await tx.group.create({
          data: {
            name: prefix + ' histórico',
            visibility: 'PRIVATE',
            creatorId: people.guest.id,
            members: { create: { userId: people.guest.id, role: 'OWNER' } },
            competitions: {
              create: {
                name: prefix + ' encerrada',
                status: 'OPEN',
                startsAt: new Date(Date.now() - 120000),
                endsAt: new Date(Date.now() - 60000),
                rules: { create: { metric: 'TASKS', pointsPerUnit: 3 } },
                participants: {
                  create: {
                    userId: people.guest.id,
                    acceptedAt: new Date(Date.now() - 130000),
                  },
                },
              },
            },
          },
        });
        await tx.task.create({
          data: {
            userId: people.guest.id,
            title: prefix + ' resultado',
            status: 'COMPLETED',
            completedAt: new Date(Date.now() - 90000),
          },
        });
        await app.listen(0, '127.0.0.1');
        const meta = {
          url: (await app.getUrl()) + '/api',
          people,
          prefix,
          historicalGroup: fixtureGroup.id,
        };
        writeFileSync(process.argv[2], JSON.stringify(meta));
        console.log('Backend de teste pronto; contas sintéticas na transação.');
        await new Promise((resolve) => {
          process.once('SIGTERM', resolve);
          process.once('SIGINT', resolve);
        });
      } finally {
        await app.close();
      }
      throw rollback;
    },
    { timeout: 360_000 },
  );
} catch (error) {
  if (error !== rollback) {
    console.error(
      'Falha no ambiente de teste:',
      error.name,
      error.code ?? '',
      error.message.split('\n')[0],
    );
    process.exitCode = 1;
  }
} finally {
  assert.equal(
    await db.user.count({ where: { keycloakId: { startsWith: prefix } } }),
    0,
  );
  await db.$disconnect();
  console.log('Transação revertida; nenhuma conta sintética persistida.');
}
