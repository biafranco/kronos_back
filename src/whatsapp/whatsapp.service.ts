import {
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Prisma, type WhatsAppInbound } from '@prisma/client';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { AIService } from '../ai/ai.service.js';
import { AIActionService } from '../ai/services/ai-action.service.js';
import { CalendarService } from '../calendar/calendar.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WhatsAppLinkService } from './whatsapp-link.service.js';
import {
  phonePattern,
  validWindow,
  WhatsAppMetaService,
  WhatsAppSendFailure,
  type IncomingMessage,
  type Reply,
} from './whatsapp-meta.service.js';
import { proposalReply } from './whatsapp-proposal.js';

const idle = 30_000;
const stale = 5 * 60_000;
const retention = 7 * 86_400_000;
const maxAttempts = 3;
const replySchema = z.object({
  text: z.string(),
  suggestionId: z.uuid().optional(),
});
const responseSchema = z.object({
  session: z
    .object({
      id: z.uuid(),
      conversationId: z.uuid(),
      phone: z.string().regex(phonePattern),
    })
    .optional(),
  replies: z.array(replySchema).max(11),
});
type Delivery = z.infer<typeof responseSchema>;
const linkCommand = /^vincular\s+(\d{8})$/i;
const decisionCommand = /^(confirmar|rejeitar)(?:\s+|:)([a-f\d-]{36})$/i;
const help =
  'Envie “agenda hoje”, “agenda amanhã”, “agenda semana”, “tarefa: título” ou “meta: título”. Para um hábito, evento ou ação de planejamento, descreva o que precisa. Use os botões para confirmar ou rejeitar propostas.';
const base = {
  phone: z.string().regex(phonePattern),
  replyTo: z.string().regex(phonePattern).optional(),
  sentAt: z.number().int(),
};
const jobSchema = z.discriminatedUnion('kind', [
  z.object({
    ...base,
    kind: z.literal('link'),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.object({ ...base, kind: z.literal('unlinked') }),
  z.object({
    ...base,
    kind: z.literal('message'),
    accountId: z.uuid(),
    conversationId: z.uuid(),
    text: z.string().max(4096),
    button: z.boolean(),
  }),
]);
type Job = z.infer<typeof jobSchema>;
type Session = { id: string; conversationId: string; phone: string };

@Injectable()
export class WhatsAppService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(WhatsAppService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private wakeScheduled = false;
  private wakeRequested = false;
  private stopping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly meta: WhatsAppMetaService,
    private readonly link: WhatsAppLinkService,
    private readonly ai: AIService,
    private readonly actions: AIActionService,
    private readonly calendar: CalendarService,
  ) {}

  onApplicationBootstrap() {
    if (!this.meta.available) {
      this.logger.log({ event: 'queue_worker', result: 'disabled' });
      return;
    }
    this.logger.log({ event: 'queue_worker', result: 'started' });
    this.timer = setInterval(() => this.wake(), idle);
    this.timer.unref();
    this.wake();
  }

  onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
  }

  async enqueue(messages: IncomingMessage[]) {
    if (!messages.length) {
      this.logger.log({
        event: 'queue_persist',
        result: 'no_eligible_messages',
      });
      return;
    }
    const accounts = await this.prisma.whatsAppAccount
      .findMany({
        where: {
          active: true,
          phone: { in: [...new Set(messages.map((message) => message.phone))] },
        },
        select: {
          id: true,
          phone: true,
          conversationId: true,
          verifiedAt: true,
        },
      })
      .catch(() => {
        this.logger.error({
          event: 'queue_persist',
          result: 'failed',
          reason: 'account_lookup',
          attempted: messages.length,
        });
        throw new ServiceUnavailableException('Fila do WhatsApp indisponível.');
      });
    const byPhone = new Map(
      accounts.map((account) => [account.phone, account]),
    );
    const data = messages.map((message) => {
      const { phone, replyTo, sentAt, text, button } = message;
      const address = { phone, sentAt, ...(replyTo && { replyTo }) };
      const code = !button && linkCommand.exec(text)?.[1];
      const account = byPhone.get(phone);
      const eligible =
        account?.conversationId &&
        account.verifiedAt &&
        account.verifiedAt.getTime() <= sentAt;
      const payload: Job = code
        ? { kind: 'link', ...address, hash: this.meta.linkHash(phone, code) }
        : !/^vincular\b|^\d{8}$/i.test(text) &&
            eligible &&
            account.conversationId
          ? {
              kind: 'message',
              ...address,
              accountId: account.id,
              conversationId: account.conversationId,
              text,
              button,
            }
          : { kind: 'unlinked', ...address };
      return { providerId: message.id, payload };
    });
    const persisted = await this.prisma.whatsAppInbound
      .createMany({
        data,
        skipDuplicates: true,
      })
      .catch(() => {
        this.logger.error({
          event: 'queue_persist',
          result: 'failed',
          reason: 'insert',
          attempted: data.length,
        });
        throw new ServiceUnavailableException('Fila do WhatsApp indisponível.');
      });
    this.logger.log({
      event: 'queue_persist',
      result: 'ok',
      attempted: data.length,
      inserted: persisted.count,
      duplicates: data.length - persisted.count,
    });
    this.wake();
  }

  private wake() {
    if (this.stopping || !this.meta.available) return;
    this.wakeRequested = true;
    if (this.running || this.wakeScheduled) return;
    this.wakeScheduled = true;
    // Acknowledge the webhook after persistence, independently of provider and LLM latency.
    setImmediate(() => {
      this.wakeScheduled = false;
      void this.drain().catch(() =>
        this.logger.error({ event: 'queue_drain', result: 'failed' }),
      );
    });
  }

  async drain() {
    if (this.running || this.stopping || !this.meta.available) return;
    this.running = true;
    this.wakeRequested = false;
    try {
      await this.recover();
      let visited = 0;
      for (; visited < 100 && !this.stopping; visited++) {
        const next = await this.prisma.whatsAppInbound.findFirst({
          where: {
            status: { in: ['PENDING', 'READY'] },
            availableAt: { lte: new Date() },
          },
          orderBy: [{ receivedAt: 'asc' }, { providerId: 'asc' }],
        });
        if (!next) break;
        if (next.status === 'READY') await this.deliver(next);
        else await this.prepare(next);
      }
      if (visited === 100) this.wakeRequested = true;
    } finally {
      this.running = false;
      if (this.wakeRequested) this.wake();
    }
  }

  private async recover() {
    const before = new Date(Date.now() - stale);
    await this.prisma.whatsAppInbound.updateMany({
      where: {
        status: 'PROCESSING',
        claimedAt: { lt: before },
        attempts: { lt: maxAttempts },
      },
      data: { status: 'PENDING', claimedAt: null },
    });
    await this.prisma.whatsAppInbound.updateMany({
      where: { status: 'PROCESSING', claimedAt: { lt: before } },
      data: { status: 'FAILED' },
    });
    // Meta may have accepted an in-flight send. An expired lease must never resend it.
    await this.prisma.whatsAppInbound.updateMany({
      where: { status: 'SENDING', claimedAt: { lt: before } },
      data: { status: 'UNKNOWN' },
    });
    await this.prisma.whatsAppInbound.updateMany({
      where: {
        status: { in: ['FAILED', 'UNKNOWN'] },
        receivedAt: { lt: new Date(Date.now() - retention) },
        OR: [
          { payload: { not: Prisma.DbNull } },
          { response: { not: Prisma.DbNull } },
        ],
      },
      data: { payload: Prisma.DbNull, response: Prisma.DbNull },
    });
  }

  private eligible(job: Job) {
    return (
      validWindow(job.sentAt) &&
      this.meta.recipient(job.replyTo ?? job.phone) === job.phone
    );
  }

  private async prepare(next: WhatsAppInbound) {
    const claimedAt = new Date();
    const lease = {
      providerId: next.providerId,
      status: 'PROCESSING',
      claimedAt,
    };
    const claimed = await this.prisma.whatsAppInbound.updateMany({
      where: {
        providerId: next.providerId,
        status: 'PENDING',
        availableAt: { lte: claimedAt },
      },
      data: { status: 'PROCESSING', claimedAt, attempts: { increment: 1 } },
    });
    if (!claimed.count) return;
    const parsed = jobSchema.safeParse(next.payload);
    if (!parsed.success || !this.eligible(parsed.data)) {
      await this.prisma.whatsAppInbound.updateMany({
        where: lease,
        data: { status: 'DONE', payload: Prisma.DbNull },
      });
      return;
    }
    const stage = async (
      delivery: Delivery,
      db: Prisma.TransactionClient = this.prisma,
    ) => {
      const saved = await db.whatsAppInbound.updateMany({
        where: lease,
        data: delivery.replies.length
          ? { status: 'READY', response: delivery, claimedAt: null }
          : { status: 'DONE', payload: Prisma.DbNull, claimedAt: null },
      });
      if (!saved.count) throw new Error('WhatsApp processing lease expired');
    };
    try {
      if (parsed.data.kind === 'link') {
        const job = parsed.data;
        // Persist the reply in the same transaction that consumes the link challenge.
        await this.link.redeem(job.phone, job.hash, job.sentAt, (db, account) =>
          stage(this.linkResponse(job, account), db),
        );
      } else {
        await stage(await this.process(next.providerId, parsed.data));
      }
    } catch {
      await this.prisma.whatsAppInbound.updateMany({
        where: lease,
        data:
          next.attempts + 1 >= maxAttempts
            ? { status: 'FAILED' }
            : {
                status: 'PENDING',
                claimedAt: null,
                availableAt: new Date(Date.now() + idle),
              },
      });
      this.logger.warn({ event: 'queue_finish', result: 'processing_error' });
    }
  }

  private linkResponse(
    job: Job,
    account: Omit<Session, 'phone'> | null,
  ): Delivery {
    return account
      ? {
          session: { ...account, phone: job.phone },
          replies: [
            {
              text: 'Telefone vinculado ao Kronos. Envie “ajuda” para ver os comandos.',
            },
          ],
        }
      : {
          replies: [
            {
              text: 'Código inválido, expirado ou telefone já vinculado. Confira a aba WhatsApp do aplicativo.',
            },
          ],
        };
  }

  private async deliver(next: WhatsAppInbound) {
    const job = jobSchema.safeParse(next.payload);
    const response = responseSchema.safeParse(next.response);
    const reply = response.success
      ? response.data.replies[next.replyIndex]
      : undefined;
    const session = response.success ? response.data.session : undefined;
    if (
      !job.success ||
      !response.success ||
      !reply ||
      !this.eligible(job.data) ||
      (session && !(await this.live(session)))
    ) {
      await this.prisma.whatsAppInbound.updateMany({
        where: {
          providerId: next.providerId,
          status: 'READY',
          replyIndex: next.replyIndex,
        },
        data: {
          status: 'DONE',
          payload: Prisma.DbNull,
          response: Prisma.DbNull,
        },
      });
      return;
    }
    const claimedAt = new Date();
    const lease = { providerId: next.providerId, status: 'SENDING', claimedAt };
    const claimed = await this.prisma.whatsAppInbound.updateMany({
      where: {
        providerId: next.providerId,
        status: 'READY',
        replyIndex: next.replyIndex,
        availableAt: { lte: claimedAt },
      },
      data: { status: 'SENDING', claimedAt, sendAttempts: { increment: 1 } },
    });
    if (!claimed.count) return;
    let providerId: string | null;
    try {
      providerId = await this.meta.send(
        job.data.replyTo ?? job.data.phone,
        job.data.sentAt,
        reply,
      );
    } catch (error) {
      const disposition =
        error instanceof WhatsAppSendFailure ? error.disposition : 'unknown';
      const retry =
        disposition === 'retry' && next.sendAttempts + 1 < maxAttempts;
      await this.prisma.whatsAppInbound.updateMany({
        where: lease,
        data: retry
          ? {
              status: 'READY',
              claimedAt: null,
              availableAt: new Date(
                Date.now() + idle * (next.sendAttempts + 1),
              ),
            }
          : { status: disposition === 'unknown' ? 'UNKNOWN' : 'FAILED' },
      });
      return;
    }
    await this.prisma.$transaction(async (tx) => {
      const more =
        providerId !== null &&
        next.replyIndex + 1 < response.data.replies.length;
      const updated = await tx.whatsAppInbound.updateMany({
        where: lease,
        data: more
          ? {
              status: 'READY',
              claimedAt: null,
              replyIndex: { increment: 1 },
              sendAttempts: 0,
            }
          : {
              status: providerId ? 'DONE' : 'SKIPPED',
              claimedAt: null,
              payload: Prisma.DbNull,
              response: Prisma.DbNull,
            },
      });
      if (updated.count && providerId && session) {
        await tx.whatsAppMessage.createMany({
          data: {
            providerId,
            inbound: false,
            content: reply.text.slice(0, 4096),
            status: 'SENT',
            accountId: session.id,
          },
          skipDuplicates: true,
        });
      }
    });
  }

  private async live(session: Session) {
    return this.prisma.whatsAppAccount.findFirst({
      where: {
        id: session.id,
        conversationId: session.conversationId,
        phone: session.phone,
        active: true,
      },
      include: { user: { select: { keycloakId: true, timezone: true } } },
    });
  }

  private async process(
    id: string,
    job: Exclude<Job, { kind: 'link' }>,
  ): Promise<Delivery> {
    if (job.kind === 'unlinked')
      return {
        replies: [
          {
            text: 'Abra a aba WhatsApp do Kronos e gere um código para seu telefone. Envie “vincular” seguido do código.',
          },
        ],
      };
    const session = {
      id: job.accountId,
      conversationId: job.conversationId,
      phone: job.phone,
    };
    const account = await this.live(session);
    if (!account) {
      this.logger.log({
        event: 'queue_message',
        result: 'binding_no_longer_active',
      });
      return { replies: [] };
    }
    const decision = decisionCommand.exec(job.text);
    const isDecision = decision && z.uuid().safeParse(decision[2]).success;
    const content =
      job.button || isDecision ? 'Decisão sobre uma proposta' : job.text;
    await this.prisma.whatsAppMessage.createMany({
      data: {
        providerId: id,
        inbound: true,
        content,
        status: 'RECEIVED',
        accountId: session.id,
      },
      skipDuplicates: true,
    });

    let responses: Reply[];
    try {
      if (isDecision && decision) {
        const status =
          decision[1].toLowerCase() === 'confirmar' ? 'ACCEPTED' : 'REJECTED';
        const result = await this.actions.resolve(
          account.user.keycloakId,
          decision[2].toLowerCase(),
          status,
          {
            accountId: session.id,
            conversationId: session.conversationId,
          },
        );
        responses = [
          {
            text:
              result.status === 'EXPIRED'
                ? 'Esta proposta expirou.'
                : status === 'ACCEPTED'
                  ? [
                      'Proposta confirmada.',
                      ...this.warnings(result.evidence),
                    ].join('\n')
                  : 'Proposta rejeitada.',
          },
        ];
      } else if (job.button || /^(confirmar|rejeitar)\b/i.test(job.text)) {
        responses = [
          { text: 'Use o botão da proposta que deseja confirmar ou rejeitar.' },
        ];
      } else {
        responses = await this.command(
          account.user.keycloakId,
          account.user.timezone,
          session.conversationId,
          content,
          id,
        );
      }
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : 0;
      const message =
        status === 429
          ? 'Limite da IA atingido. Tente novamente mais tarde.'
          : status === 404
            ? 'Proposta ou atividade indisponível neste vínculo.'
            : status === 403
              ? 'O assistente está desativado nas preferências da conta.'
              : status === 409 || status === 400
                ? (error as HttpException).message
                : 'Não consegui responder agora. Envie uma nova mensagem para tentar novamente.';
      responses = [{ text: message }];
    }
    return { replies: responses, session };
  }

  private warnings(evidence: Prisma.JsonValue | undefined) {
    if (
      !evidence ||
      typeof evidence !== 'object' ||
      Array.isArray(evidence) ||
      !Array.isArray(evidence.warnings)
    )
      return [];
    return evidence.warnings.filter(
      (warning): warning is string => typeof warning === 'string',
    );
  }

  private async command(
    keycloakId: string,
    timezone: string,
    conversationId: string,
    text: string,
    providerId: string,
  ): Promise<Reply[]> {
    const command = text.toLocaleLowerCase('pt-BR');
    if (['ajuda', 'oi', 'olá', 'ola', 'menu'].includes(command))
      return [{ text: help }];
    const agenda = /^agenda(?:\s+(hoje|amanh[ãa]|semana))?$/.exec(command);
    if (agenda) {
      let start = DateTime.now().setZone(timezone).startOf('day');
      if (agenda[1]?.startsWith('amanh')) start = start.plus({ days: 1 });
      const end = agenda[1] === 'semana' ? start.plus({ days: 6 }) : start;
      const result = await this.calendar.findAll(keycloakId, {
        from: start.toISODate()!,
        to: end.toISODate()!,
      });
      const items = result.days.flatMap((day) =>
        day.items.map((item) => ({ day: day.date, item })),
      );
      if (!items.length)
        return [
          { text: 'Você não tem atividades na agenda para esse período.' },
        ];
      const lines = items.slice(0, 20).map(({ day, item }) => {
        const time = item.allDay
          ? 'dia inteiro'
          : DateTime.fromISO(item.startsAt, { zone: timezone }).toFormat(
              'HH:mm',
            );
        return `${day.split('-').reverse().join('/')} · ${time} · ${item.title}`;
      });
      return [
        {
          text: [
            'Agenda',
            ...lines,
            ...(items.length > 20
              ? ['Veja os demais itens no aplicativo.']
              : []),
          ].join('\n'),
        },
      ];
    }
    const result = await this.ai.sendMessage(
      keycloakId,
      conversationId,
      text,
      true,
      providerId,
    );
    return [
      { text: result.assistantMessage.content },
      ...result.assistantMessage.suggestions.map((item) =>
        proposalReply(item, timezone),
      ),
    ];
  }
}
