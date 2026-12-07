import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { Test } from '@nestjs/testing';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../../dist/app.module.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { PrismaService } from '../../dist/prisma/prisma.service.js';
import { configureHttp } from '../../dist/configure-http.js';

const database = new URL(process.env.KRONOS_INTEGRATION_DATABASE_URL);
assert.equal(database.hostname, '127.0.0.1');
assert.match(database.pathname, /^\/kronos_test_[a-f0-9]{24}$/);
assert.equal(process.env.DATABASE_URL, database.href);

const claims = { sub: 'synthetic-benchmark', preferred_username: 'benchmark', email: 'benchmark@example.test' };
const module = await Test.createTestingModule({ imports: [AppModule] })
  .overrideProvider(AuthService).useValue({ validateToken: () => claims })
  .compile();
const app = module.createNestApplication(new FastifyAdapter(), { rawBody: true });
configureHttp(app);

try {
  await app.init();
  const db = app.get(PrismaService);
  const user = await db.user.create({ data: {
    keycloakId: claims.sub, username: claims.preferred_username, email: claims.email, name: 'Synthetic benchmark',
  } });
  const day = new Date('2026-12-01T15:00:00Z');
  await db.task.createMany({ data: Array.from({ length: 1000 }, (_, index) => ({
    userId: user.id, title: `Synthetic task ${index}`, dueAt: new Date(day.getTime() + (index % 30) * 86_400_000),
    ...(index % 2 === 0 ? { status: 'COMPLETED', completedAt: day } : {}),
  })) });
  await db.event.createMany({ data: Array.from({ length: 200 }, (_, index) => ({
    userId: user.id, title: `Synthetic event ${index}`,
    startsAt: new Date(day.getTime() + index * 3_600_000), endsAt: new Date(day.getTime() + (index + 1) * 3_600_000),
  })) });
  const visit = async url => {
    const response = await app.inject({ method: 'GET', url, headers: { authorization: 'Bearer synthetic' } });
    assert.equal(response.statusCode, 200, url);
    return Buffer.byteLength(response.body);
  };
  for (const url of [
    '/api/tasks?history=completed&limit=25',
    '/api/calendar?from=2026-12-01&to=2026-12-07',
    '/api/events?from=2026-12-01&to=2026-12-07',
    '/api/gamification/overview',
  ]) {
    await visit(url);
    const times = [];
    let responseBytes;
    for (let sample = 0; sample < 12; sample++) {
      const start = performance.now();
      responseBytes = await visit(url);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    console.log(JSON.stringify({ url, samples: times.length, p50ms: times[5], p95ms: times[11], responseBytes }));
  }
  console.log(JSON.stringify({ node: process.version, rssBytes: process.memoryUsage().rss }));
} finally {
  await app.close();
}
