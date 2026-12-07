import { randomUUID } from 'node:crypto';
import {
  WhatsAppSendFailure,
  type WhatsAppMetaService,
} from '../../src/whatsapp/whatsapp-meta.service.js';
import { WhatsAppService } from '../../src/whatsapp/whatsapp.service.js';
import { integrationFixtures } from './fixtures.js';

const fx = integrationFixtures();
const phone = '15550001111';

it('recovers processing and ready replies while preserving an uncertain send across restarts', async () => {
  const user = await fx.user();
  const conversation = await fx.db.aIConversation.create({
    data: { userId: user.id, origin: 'WHATSAPP' },
  });
  const account = await fx.db.whatsAppAccount.create({
    data: {
      userId: user.id,
      active: true,
      phone,
      conversationId: conversation.id,
      verifiedAt: new Date(),
    },
  });
  const session = { id: account.id, conversationId: conversation.id, phone };
  const payload = {
    kind: 'message',
    phone,
    sentAt: Date.now(),
    accountId: account.id,
    conversationId: conversation.id,
    text: 'ajuda',
    button: false,
  };
  const response = {
    session,
    replies: [{ text: 'primeira' }, { text: 'segunda' }],
  };
  const stale = new Date(Date.now() - 360_000);
  const [abandoned, staged, interrupted, failed] = await Promise.all([
    fx.db.whatsAppInbound.create({
      data: {
        providerId: randomUUID(),
        payload,
        status: 'PROCESSING',
        claimedAt: stale,
        attempts: 1,
      },
    }),
    fx.db.whatsAppInbound.create({
      data: {
        providerId: randomUUID(),
        payload,
        response,
        status: 'READY',
        replyIndex: 1,
      },
    }),
    fx.db.whatsAppInbound.create({
      data: {
        providerId: randomUUID(),
        payload,
        response,
        status: 'SENDING',
        claimedAt: stale,
      },
    }),
    fx.db.whatsAppInbound.create({
      data: { providerId: randomUUID(), payload, response, status: 'READY' },
    }),
  ]);
  const send = vi.fn<WhatsAppMetaService['send']>(
    async (_phone, _time, reply) => {
      if (reply.text === 'primeira') throw new WhatsAppSendFailure('unknown');
      return 'synthetic-' + randomUUID();
    },
  );
  const services = {
    available: true,
    recipient: (value: string) => value,
    send,
  } as unknown as WhatsAppMetaService;
  const worker = () =>
    new WhatsAppService(
      fx.db,
      services,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  await worker().drain();
  const read = (providerId: string) =>
    fx.db.whatsAppInbound.findUnique({ where: { providerId } });
  expect(await read(abandoned.providerId)).toMatchObject({
    status: 'DONE',
    attempts: 2,
    response: null,
  });
  expect(await read(staged.providerId)).toMatchObject({
    status: 'DONE',
    response: null,
  });
  expect(await read(interrupted.providerId)).toMatchObject({
    status: 'UNKNOWN',
    response,
  });
  expect(await read(failed.providerId)).toMatchObject({
    status: 'UNKNOWN',
    response,
  });
  expect(
    send.mock.calls
      .map(([, , reply]) => reply.text)
      .filter((text) => text === 'segunda'),
  ).toHaveLength(1);
  expect(
    send.mock.calls
      .map(([, , reply]) => reply.text)
      .filter((text) => text === 'primeira'),
  ).toHaveLength(1);
  expect(
    await fx.db.whatsAppMessage.count({
      where: { accountId: account.id, inbound: false },
    }),
  ).toBe(2);
  await worker().drain();
  expect(send).toHaveBeenCalledTimes(3);
  await fx.db.whatsAppInbound.update({
    where: { providerId: failed.providerId },
    data: { receivedAt: new Date(Date.now() - 8 * 86_400_000) },
  });
  await worker().drain();
  expect(await read(failed.providerId)).toMatchObject({
    status: 'UNKNOWN',
    response: null,
    payload: null,
  });
});

it('backs off a known rejection, then confirms it once under competing workers', async () => {
  const providerId = randomUUID();
  const payload = { kind: 'unlinked', phone, sentAt: Date.now() };
  const response = { replies: [{ text: 'fixture' }] };
  await fx.db.whatsAppInbound.create({
    data: { providerId, status: 'READY', payload, response },
  });
  const send = vi
    .fn<WhatsAppMetaService['send']>()
    .mockRejectedValueOnce(new WhatsAppSendFailure('retry'))
    .mockResolvedValue('synthetic-accepted');
  const services = {
    available: true,
    recipient: (value: string) => value,
    send,
  } as unknown as WhatsAppMetaService;
  const worker = () =>
    new WhatsAppService(
      fx.db,
      services,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  await worker().drain();
  expect(
    await fx.db.whatsAppInbound.findUnique({ where: { providerId } }),
  ).toMatchObject({ status: 'READY', sendAttempts: 1 });
  await worker().drain();
  expect(send).toHaveBeenCalledTimes(1);
  await fx.db.whatsAppInbound.update({
    where: { providerId },
    data: { availableAt: new Date(0) },
  });
  await Promise.all([worker().drain(), worker().drain()]);
  expect(
    await fx.db.whatsAppInbound.findUnique({ where: { providerId } }),
  ).toMatchObject({ status: 'DONE', sendAttempts: 2 });
  expect(send).toHaveBeenCalledTimes(2);
});
