import { randomUUID } from 'node:crypto';
import { OnboardingService } from '../../src/onboarding/onboarding.service.js';
import { UsersService } from '../../src/users/users.service.js';
import { integrationFixtures } from './fixtures.js';

const fx = integrationFixtures();

it('synchronizes the same new OIDC identity concurrently and preserves conflicts across subjects', async () => {
  const service = new UsersService(fx.db);
  const sub = randomUUID();
  const claims = { sub, preferred_username: sub, email: `${sub}@example.test` };
  try {
    const profiles = await Promise.all(Array.from({ length: 5 }, () => service.syncUser(claims)));
    expect(new Set(profiles.map(profile => profile.id)).size).toBe(1);
    expect(await fx.db.userPreferences.count({ where: { userId: profiles[0].id } })).toBe(1);
    await expect(service.syncUser({ ...claims, sub: randomUUID() })).rejects.toMatchObject({ status: 409 });
  } finally {
    await fx.db.user.deleteMany({ where: { keycloakId: sub } });
  }
});

it.each(['email', 'preferred_username'] as const)('rejects one of two concurrent subjects sharing only %s', async (field) => {
  const service = new UsersService(fx.db);
  const subjects = [randomUUID(), randomUUID()];
  const shared = randomUUID();
  const claims = subjects.map(sub => ({
    sub,
    email: `${field === 'email' ? shared : sub}@example.test`,
    preferred_username: field === 'preferred_username' ? shared : sub,
  }));
  const where = { keycloakId: { in: subjects } };
  try {
    const results = await Promise.allSettled(claims.map(identity => service.syncUser(identity)));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ status: 409 }) });
    const accounts = await fx.db.user.findMany({ where, include: { preferences: true } });
    expect(accounts).toHaveLength(1);
    expect(accounts[0].preferences).not.toBeNull();
  } finally {
    await fx.db.user.deleteMany({ where });
  }
});

it('keeps the first onboarding preferences when completions overlap', async () => {
  const onboarding = new OnboardingService(fx.db);
  const user = await fx.user();
  const setup = { mainObjective: 'PERSONAL', organizationStyle: 'SIMPLE', challenges: [] } as const;
  const profiles = await Promise.all([30, 90].map(dailyAvailabilityMinutes => onboarding.complete(user.keycloakId, {
    ...setup, challenges: [], dailyAvailabilityMinutes,
  })));
  expect(profiles[0].onboardedAt).toBeInstanceOf(Date);
  expect(profiles[0].onboardedAt).toEqual(profiles[1].onboardedAt);
  expect(profiles[0].preferences).toEqual(profiles[1].preferences);
  expect(await fx.db.category.count({ where: { userId: user.id } })).toBe(5);
  await expect(onboarding.complete(randomUUID(), {
    ...setup, challenges: [], dailyAvailabilityMinutes: 30,
  })).rejects.toMatchObject({ status: 404 });
});
