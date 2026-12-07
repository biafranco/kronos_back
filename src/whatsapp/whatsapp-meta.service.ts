import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { DateTime } from 'luxon';
import { PrismaService } from '../prisma/prisma.service.js';

export const phonePattern = /^[1-9]\d{7,14}$/;
export const serviceWindow = 24 * 60 * 60 * 1000;
export const validWindow = (sentAt: number, now = Date.now()) =>
  sentAt <= now + 60_000 && sentAt > now - serviceWindow;

const messageSchema = z.object({
  id: z.string().min(1).max(512),
  from: z.string().regex(phonePattern).optional(),
  timestamp: z.string().regex(/^\d{1,12}$/),
  type: z.string(),
  text: z.object({ body: z.string().max(4096) }).optional(),
  interactive: z
    .object({
      type: z.string(),
      button_reply: z.object({ id: z.string().max(256) }).optional(),
    })
    .optional(),
});
const envelope = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(z.unknown()),
});
const entrySchema = z.object({ id: z.string(), changes: z.array(z.unknown()) });
const changeSchema = z.object({
  field: z.string(),
  value: z.record(z.string(), z.unknown()),
});
const metadataSchema = z.object({
  phone_number_id: z.string(),
  display_phone_number: z.string(),
});

export function normalizePhone(value: string) {
  const phone = value
    .trim()
    .replace(/^\+/, '')
    .replace(/[\s().-]/g, '');
  return phonePattern.test(phone) ? phone : null;
}

function brazilianMobileBase(phone: string) {
  // Only Brazilian mobiles with a legacy mobile prefix can have this alias.
  const match =
    /^(55)(1[1-9]|2[12478]|3[1-578]|4[1-9]|5[1345]|6[1-9]|7[134579]|8[1-9]|9[1-9])(?:9)?([6-9]\d{7})$/.exec(
      phone,
    );
  return match ? match[1] + match[2] + match[3] : null;
}

export type IncomingMessage = {
  id: string;
  phone: string;
  replyTo?: string;
  sentAt: number;
  text: string;
  button: boolean;
};
export type Reply = { text: string; suggestionId?: string };

function matches(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class WhatsAppSendFailure extends ServiceUnavailableException {
  constructor(readonly disposition: 'retry' | 'permanent' | 'unknown') {
    super('Falha ao enviar resposta pelo WhatsApp.');
  }
}

@Injectable()
export class WhatsAppMetaService {
  private readonly logger = new Logger(WhatsAppMetaService.name);
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  private get(key: string) {
    return this.config.get<string>(`WHATSAPP_${key}`)?.trim() ?? '';
  }

  get testNumber() {
    return normalizePhone(this.get('TEST_NUMBER')) ?? '';
  }

  private billingDate() {
    return DateTime.now().setZone(this.get('BILLING_TIMEZONE') || 'UTC');
  }

  get available() {
    return (
      this.get('ENABLED') === 'true' &&
      this.billingDate().isValid &&
      /^v\d+\.\d+$/.test(this.get('GRAPH_API_VERSION')) &&
      /^\d+$/.test(this.get('PHONE_NUMBER_ID')) &&
      /^\d+$/.test(this.get('BUSINESS_ACCOUNT_ID')) &&
      phonePattern.test(this.testNumber) &&
      this.recipients().size > 0 &&
      this.aliases(this.recipients()) !== null &&
      ['APP_SECRET', 'ACCESS_TOKEN', 'VERIFY_TOKEN'].every((key) =>
        this.get(key),
      )
    );
  }

  private recipients() {
    return new Set(
      this.get('TEST_RECIPIENTS')
        .split(',')
        .map(normalizePhone)
        .filter(
          (phone): phone is string =>
            phone !== null && phone !== this.testNumber,
        ),
    );
  }

  private aliases(recipients: Set<string>) {
    const aliases = new Map<string, string>();
    const configured = this.get('TEST_RECIPIENT_ALIASES');
    if (!configured) return aliases;
    for (const pair of configured.split(',')) {
      const [rawAlias, rawCanonical, ...extra] = pair.split('=');
      const alias = normalizePhone(rawAlias);
      const canonical = normalizePhone(rawCanonical ?? '');
      const base = alias && brazilianMobileBase(alias);
      if (
        extra.length ||
        !alias ||
        !canonical ||
        !base ||
        base !== brazilianMobileBase(canonical) ||
        alias.length === canonical.length ||
        recipients.has(alias) ||
        alias === this.testNumber ||
        !recipients.has(canonical) ||
        aliases.has(alias)
      )
        return null;
      aliases.set(alias, canonical);
    }
    return aliases;
  }

  private resolveRecipient(
    phone: string,
    recipients: Set<string>,
    aliases: Map<string, string>,
  ) {
    const base = brazilianMobileBase(phone);
    const alternate =
      base && (phone === base ? `${base.slice(0, 4)}9${base.slice(4)}` : base);
    if (phone === this.testNumber || alternate === this.testNumber) {
      return { phone: null, reason: 'recipient_not_allowed' };
    }
    const exact = recipients.has(phone);
    const alternateAllowed = alternate !== null && recipients.has(alternate);
    if (exact && alternateAllowed) {
      return { phone: null, reason: 'recipient_alias_ambiguous' };
    }
    return {
      phone: exact
        ? phone
        : (aliases.get(phone) ?? (alternateAllowed ? alternate : null)),
      reason: 'recipient_not_allowed',
    };
  }

  recipient(value: string) {
    const phone = normalizePhone(value);
    if (!phone) return null;
    const recipients = this.recipients();
    const aliases = this.aliases(recipients);
    return aliases
      ? this.resolveRecipient(phone, recipients, aliases).phone
      : null;
  }

  allowed(phone: string) {
    return this.recipient(phone) !== null;
  }

  requireAvailable() {
    if (!this.available) {
      this.logger.warn({
        event: 'whatsapp_unavailable',
        reason: 'configuration',
      });
      throw new ServiceUnavailableException('WhatsApp de teste indisponível.');
    }
  }

  challenge(mode: unknown, token: unknown, challenge: unknown) {
    this.requireAvailable();
    if (
      mode !== 'subscribe' ||
      typeof token !== 'string' ||
      !matches(token, this.get('VERIFY_TOKEN')) ||
      typeof challenge !== 'string' ||
      !/^\d{1,100}$/.test(challenge)
    ) {
      throw new ForbiddenException();
    }
    return challenge;
  }

  read(
    raw: Buffer | undefined,
    signature: string | undefined,
    body: unknown,
  ): IncomingMessage[] {
    this.requireAvailable();
    if (!raw || !signature || !/^sha256=[a-fA-F0-9]{64}$/.test(signature)) {
      this.logger.warn({
        event: 'webhook_signature',
        result: 'invalid',
        reason: 'missing_or_malformed',
      });
      throw new ForbiddenException();
    }
    const expected = createHmac('sha256', this.get('APP_SECRET'))
      .update(raw)
      .digest('hex');
    if (!matches(signature.slice(7).toLowerCase(), expected)) {
      this.logger.warn({
        event: 'webhook_signature',
        result: 'invalid',
        reason: 'digest_mismatch',
      });
      throw new ForbiddenException();
    }
    this.logger.log({ event: 'webhook_signature', result: 'valid' });

    const parsed = envelope.safeParse(body);
    const discarded: Record<string, number> = {};
    const drop = (reason: string) => {
      discarded[reason] = (discarded[reason] ?? 0) + 1;
    };
    const messages: IncomingMessage[] = [];
    let changes = 0;
    let incomingCount = 0;
    let statuses = 0;
    let aliasMatches = 0;
    const recipients = this.recipients();
    const aliases = this.aliases(recipients);

    if (!parsed.success) drop('invalid_envelope');
    for (const item of parsed.success ? parsed.data.entry : []) {
      const entry = entrySchema.safeParse(item);
      if (!entry.success) {
        drop('invalid_entry');
        continue;
      }
      for (const item of entry.data.changes) {
        changes++;
        const change = changeSchema.safeParse(item);
        if (!change.success) {
          drop('invalid_change');
          continue;
        }
        const incoming = change.data.value.messages;
        if (Array.isArray(incoming)) incomingCount += incoming.length;
        const reports = change.data.value.statuses;
        if (Array.isArray(reports)) statuses += reports.length;

        if (entry.data.id !== this.get('BUSINESS_ACCOUNT_ID')) {
          drop('waba_mismatch');
          continue;
        }
        if (change.data.field !== 'messages') {
          drop('other_field');
          continue;
        }
        const metadata = metadataSchema.safeParse(change.data.value.metadata);
        if (!metadata.success) {
          drop('invalid_metadata');
          continue;
        }
        if (metadata.data.phone_number_id !== this.get('PHONE_NUMBER_ID')) {
          drop('phone_number_id_mismatch');
          continue;
        }
        if (
          metadata.data.display_phone_number.replace(/\D/g, '') !==
          this.testNumber
        ) {
          drop('display_phone_mismatch');
          continue;
        }
        if (
          incoming === undefined ||
          (Array.isArray(incoming) && !incoming.length)
        ) {
          drop(
            Array.isArray(reports) && reports.length
              ? 'status_only'
              : 'no_messages',
          );
          continue;
        }
        if (!Array.isArray(incoming)) {
          drop('invalid_messages');
          continue;
        }
        for (const item of incoming) {
          const result = messageSchema.safeParse(item);
          if (!result.success) {
            drop('invalid_message');
            continue;
          }
          const value = result.data;
          const from = value.from;
          if (!from) {
            drop('sender_phone_unavailable');
            continue;
          }
          const recipient =
            aliases && this.resolveRecipient(from, recipients, aliases);
          const phone = recipient?.phone;
          if (!phone) {
            drop(recipient?.reason ?? 'invalid_recipient_aliases');
            continue;
          }
          const sentAt = Number(value.timestamp) * 1000;
          if (!validWindow(sentAt)) {
            drop('outside_service_window');
            continue;
          }
          const button =
            value.type === 'interactive' &&
            value.interactive?.type === 'button_reply';
          if (value.type !== 'text' && !button) {
            drop('unsupported_message_type');
            continue;
          }
          const text = button
            ? value.interactive?.button_reply?.id
            : value.text?.body.trim();
          if (!text) {
            drop('empty_message');
            continue;
          }
          const alias = phone !== from;
          if (alias) aliasMatches++;
          messages.push({
            id: value.id,
            phone,
            ...(alias && { replyTo: from }),
            sentAt,
            text,
            button,
          });
        }
      }
    }
    this.logger.log({
      event: 'webhook_events',
      entries: parsed.success ? parsed.data.entry.length : 0,
      changes,
      incoming: incomingCount,
      statuses,
      accepted: messages.length,
      aliasMatches,
      discarded,
    });
    return messages;
  }

  linkHash(phone: string, code: string) {
    return createHmac('sha256', this.get('APP_SECRET'))
      .update(`kronos-link:${phone}:${code}`)
      .digest('hex');
  }

  private async reserveFreeMessage() {
    const date = this.billingDate();
    const month = date.year * 12 + date.month;
    const key = `whatsapp-outbound:${this.get('PHONE_NUMBER_ID')}`;
    // Count attempts, including uncertain delivery outcomes, against the monthly allowance.
    return this.prisma.$executeRaw`
      INSERT INTO "AIRateLimit" ("key", "window", "count") VALUES (${key}, ${month}, 1)
      ON CONFLICT ("key") DO UPDATE SET
        "window" = EXCLUDED."window",
        "count" = CASE WHEN "AIRateLimit"."window" = EXCLUDED."window"
                       THEN "AIRateLimit"."count" + 1 ELSE 1 END
      WHERE "AIRateLimit"."window" < EXCLUDED."window"
         OR ("AIRateLimit"."window" = EXCLUDED."window" AND "AIRateLimit"."count" < 1000)
    `;
  }

  async send(phone: string, sentAt: number, reply: Reply) {
    this.requireAvailable();
    if (!this.allowed(phone) || !validWindow(sentAt)) {
      this.logger.warn({
        event: 'graph_send',
        result: 'skipped',
        reason: 'recipient_or_service_window',
      });
      return null;
    }
    const reserved = await this.reserveFreeMessage().catch(() => {
      this.logger.error({
        event: 'graph_send',
        result: 'failed',
        reason: 'allowance_lookup',
      });
      throw new WhatsAppSendFailure('retry');
    });
    if (!reserved || !validWindow(sentAt)) {
      this.logger.warn({
        event: 'graph_send',
        result: 'skipped',
        reason: 'allowance_or_service_window',
      });
      return null;
    }

    const body = reply.suggestionId
      ? {
          type: 'interactive',
          interactive: {
            type: 'button',
            body: { text: reply.text },
            action: {
              buttons: [
                {
                  type: 'reply',
                  reply: {
                    id: `confirmar:${reply.suggestionId}`,
                    title: 'Confirmar',
                  },
                },
                {
                  type: 'reply',
                  reply: {
                    id: `rejeitar:${reply.suggestionId}`,
                    title: 'Rejeitar',
                  },
                },
              ],
            },
          },
        }
      : {
          type: 'text',
          text: {
            body: Array.from(reply.text).slice(0, 4096).join(''),
            preview_url: false,
          },
        };

    const response = await fetch(
      `https://graph.facebook.com/${this.get('GRAPH_API_VERSION')}/${this.get('PHONE_NUMBER_ID')}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.get('ACCESS_TOKEN')}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: phone,
          ...body,
        }),
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      },
    ).catch((error: unknown) => {
      this.logger.warn({
        event: 'graph_send',
        result: 'failed',
        reason:
          error instanceof Error && error.name === 'TimeoutError'
            ? 'timeout'
            : 'network',
      });
      throw new WhatsAppSendFailure('unknown');
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const parsed = z
        .object({
          error: z.object({
            code: z.number().int(),
            error_subcode: z.number().int().optional(),
          }),
        })
        .safeParse(payload);
      this.logger.warn({
        event: 'graph_send',
        result: 'rejected',
        status: response.status,
        ...(parsed.success && {
          code: parsed.data.error.code,
          subcode: parsed.data.error.error_subcode,
        }),
      });
      throw new WhatsAppSendFailure(
        response.status === 429
          ? 'retry'
          : response.status >= 500
            ? 'unknown'
            : 'permanent',
      );
    }
    const result = z
      .object({
        messages: z.array(z.object({ id: z.string().min(1).max(512) })).min(1),
      })
      .safeParse(payload);
    if (!result.success) {
      this.logger.warn({
        event: 'graph_send',
        result: 'invalid_response',
        status: response.status,
      });
      throw new WhatsAppSendFailure('unknown');
    }
    this.logger.log({
      event: 'graph_send',
      result: 'accepted',
      status: response.status,
    });
    return result.data.messages[0].id;
  }
}
