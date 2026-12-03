import { WhatsAppLinkService } from './whatsapp-link.service.js';

const phone = '5511999999999';

function fixture(expiry: Date, attempts = 0) {
  const account = {
    id: 'account',
    userId: 'owner',
    expiry,
    attempts,
    hash: 'expected',
    used: false,
  };
  const tx = {
    whatsAppAccount: {
      findUnique: vi.fn(async () => (account.used ? { id: account.id } : null)),
      findMany: vi.fn(async ({ where }) =>
        account.expiry > where.linkExpiresAt.gt &&
        account.attempts < where.linkAttempts.lt &&
        where.linkPhone === phone &&
        where.linkCodeHash === account.hash
          ? [account]
          : [],
      ),
      updateMany: vi.fn(async ({ where, data }) => {
        if (data.active) {
          account.used = true;
          return { count: 1 };
        }
        if (
          account.expiry > where.linkExpiresAt.gt &&
          account.attempts < where.linkAttempts.lt
        )
          account.attempts++;
        return { count: 0 };
      }),
      update: vi.fn(),
    },
    aIConversation: { create: vi.fn().mockResolvedValue({ id: 'thread' }) },
  };
  const prisma = {
    $transaction: vi.fn(async (fn) => fn(tx)),
    user: {
      findUnique: vi.fn(async ({ where }) => ({ id: where.keycloakId })),
    },
    whatsAppMessage: { findMany: vi.fn(async () => []) },
  };
  return {
    link: new WhatsAppLinkService(prisma as never, {} as never),
    tx,
    account,
    prisma,
  };
}

describe('WhatsApp linking', () => {
  it('does not redeem an expired challenge even if the hash matches', async () => {
    const { link, tx } = fixture(new Date(0));
    await expect(
      link.redeem(phone, 'expected', Date.now()),
    ).resolves.toBeNull();
    expect(tx.aIConversation.create).not.toHaveBeenCalled();
  });

  it('binds the expected phone once and provisions a conversation for the same owner', async () => {
    const { link, tx } = fixture(new Date(Date.now() + 60_000));
    await expect(
      link.redeem('5511888888888', 'expected', Date.now()),
    ).resolves.toBeNull();
    await expect(link.redeem(phone, 'expected', Date.now())).resolves.toEqual({
      id: 'account',
      conversationId: 'thread',
    });
    await expect(
      link.redeem(phone, 'expected', Date.now()),
    ).resolves.toBeNull();
    expect(tx.aIConversation.create).toHaveBeenCalledExactlyOnceWith({
      data: { userId: 'owner', title: 'WhatsApp', origin: 'WHATSAPP' },
    });
    expect(tx.whatsAppAccount.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          linkCodeHash: null,
          linkExpiresAt: null,
          active: true,
          phone,
        }),
      }),
    );
  });

  it('locks a challenge on the fifth failed attempt', async () => {
    const { link, account, tx } = fixture(new Date(Date.now() + 60_000), 4);
    await expect(link.redeem(phone, 'wrong', Date.now())).resolves.toBeNull();
    expect(account.attempts).toBe(5);
    await expect(
      link.redeem(phone, 'expected', Date.now()),
    ).resolves.toBeNull();
    expect(tx.aIConversation.create).not.toHaveBeenCalled();
  });

  it('queries history only through the authenticated owner', async () => {
    const { link, prisma } = fixture(new Date());
    await link.history('another-account');
    expect(prisma.whatsAppMessage.findMany).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        where: { account: { userId: 'another-account' } },
      }),
    );
  });
});
