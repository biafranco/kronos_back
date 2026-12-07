import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { ExecutionContext } from '@nestjs/common';
import { configureHttp } from '../../src/configure-http.js';
import { FocusController } from '../../src/focus/focus.controller.js';
import { FocusService } from '../../src/focus/focus.service.js';
import { integrationFixtures } from './fixtures.js';

const fx = integrationFixtures();

it('validates the server timer contract and returns HTTP 409 for a second active session', async () => {
  const user = await fx.user();
  const module = await Test.createTestingModule({
    controllers: [FocusController],
    providers: [{ provide: FocusService, useValue: fx.focus }],
  }).compile();
  const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  app.useGlobalGuards({
    canActivate(context: ExecutionContext) {
      context.switchToHttp().getRequest<{ user: { sub: string } }>().user = { sub: user.keycloakId };
      return true;
    },
  });
  configureHttp(app);
  try {
    await app.init();
    const post = (payload: object) => app.inject({
      method: 'POST',
      url: '/api/focus/sessions',
      payload,
    });
    const plan = { plannedSeconds: 60, phase: 'FOCUS' };
    expect((await post({ ...plan, elapsedSeconds: 60 })).statusCode).toBe(400);
    expect((await post({ ...plan, plannedSeconds: 59 })).statusCode).toBe(400);
    expect((await post({ ...plan, plannedSeconds: 7201 })).statusCode).toBe(400);
    const result = await Promise.all([post(plan), post(plan)]);
    expect(result.map(({ statusCode }) => statusCode).sort((a, b) => a - b)).toEqual([201, 409]);
    expect(await fx.db.focusSession.count({ where: { userId: user.id } })).toBe(1);
  } finally {
    await app.close();
  }
});
