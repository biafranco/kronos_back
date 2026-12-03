import { HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { AIRateLimitService } from './ai-rate-limit.service.js';

describe('AIRateLimitService', () => {
  afterEach(() => vi.restoreAllMocks());

  function fixture() {
    const executeRaw = vi.fn().mockResolvedValue(1);
    const transaction = vi.fn(
      async (run: (tx: { $executeRaw: typeof executeRaw }) => Promise<void>) =>
        run({ $executeRaw: executeRaw }),
    );
    const config = { get: vi.fn().mockReturnValue(undefined) };
    const limiter = new AIRateLimitService(
      { $transaction: transaction } as unknown as PrismaService,
      config as unknown as ConfigService,
    );
    return { limiter, executeRaw, transaction, config };
  }

  it('reserves shared and per-user quotas in one transaction before generation', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const { limiter, executeRaw, transaction, config } = fixture();
    config.get.mockImplementation((key) =>
      key === 'AI_GLOBAL_DAILY_LIMIT' ? '50' : undefined,
    );

    await limiter.consume('owner', true);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(
      executeRaw.mock.calls.map(([, key, window, max]) => [key, window, max]),
    ).toEqual([
      ['global:day', 20_833, 50],
      ['global:minute', 30_000_000, 15],
      ['user:owner:day', 20_833, 20],
      ['user:owner:minute', 30_000_000, 3],
      ['dashboard:owner', 2_000_000, 1],
    ]);
  });

  it('aborts the reservation and returns HTTP 429 if a limit is exhausted', async () => {
    const { limiter, executeRaw } = fixture();
    executeRaw.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    await expect(limiter.consume('owner')).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
    expect(executeRaw).toHaveBeenCalledTimes(2);
  });
});
