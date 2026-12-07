import type { HistoryPageDto } from '../shared/dtos/history-page.dto.js';
import {
  Injectable,
  NotFoundException,
  BadGatewayException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';

import { createHash } from 'node:crypto';
import {
  describeCreation,
  parseExplicitCreation,
} from './explicit-creation.js';
import { AIActionService } from './services/ai-action.service.js';
import type { AISuggestionResponse } from './schemas/ai-response.schema.js';
import { Origin, Prisma } from '@prisma/client';
import { aiActionSchema } from './schemas/ai-action.schema.js';
import {
  DashboardSuggestionsService,
  dashboardLimit,
} from './services/dashboard-suggestions.service.js';
import { AIRateLimitService } from './services/ai-rate-limit.service.js';

import { PrismaService } from '../prisma/prisma.service.js';

import { LLMService } from './services/llm.service.js';

import type { LLMMessage } from './services/llm.service.js';

import { AIContextService } from './services/ai-context.service.js';

import { aiResponseSchema } from './schemas/ai-response.schema.js';

import { providerContext } from './services/provider-context.js';
import { ASSISTANT_PROMPT } from './prompts/assistant.prompt.js';

@Injectable()
export class AIService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LLMService,
    private readonly context: AIContextService,
    private readonly rateLimit: AIRateLimitService,
    private readonly dashboard: DashboardSuggestionsService,
    private readonly actions: AIActionService,
  ) {}

  async listConversations(
    keycloakId: string,
    { after, limit }: HistoryPageDto = {},
  ) {
    const user = await this.context.getUser(keycloakId);

    const where = { userId: user.id, origin: Origin.MANUAL };
    if (
      after &&
      !(await this.prisma.aIConversation.findFirst({
        where: { ...where, id: after },
        select: { id: true },
      }))
    ) {
      throw new NotFoundException('Página indisponível.');
    }
    return this.prisma.aIConversation.findMany({
      where,
      take: limit ?? 30,
      ...(after && { cursor: { id: after }, skip: 1 }),
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      include: {
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });
  }

  async createConversation(keycloakId: string, title?: string) {
    const user = await this.context.getEnabledUser(keycloakId);

    return this.prisma.aIConversation.create({
      data: {
        userId: user.id,
        title: title?.trim() || 'Nova conversa',
      },
    });
  }

  async getConversation(keycloakId: string, conversationId: string) {
    const user = await this.context.getUser(keycloakId);

    const conversation = await this.prisma.aIConversation.findFirst({
      where: {
        id: conversationId,
        userId: user.id,
      },
      include: {
        messages: {
          orderBy: { createdAt: 'asc' },
          include: {
            suggestions: true,
          },
        },
      },
    });

    if (!conversation) {
      throw new NotFoundException('Conversation not found');
    }

    return conversation;
  }

  async removeConversation(keycloakId: string, conversationId: string) {
    const user = await this.context.getUser(keycloakId);

    await this.prisma.$transaction(async (tx) => {
      const conversation = await tx.aIConversation.findFirst({
        where: {
          id: conversationId,
          userId: user.id,
          origin: Origin.MANUAL,
        },
      });

      if (!conversation) {
        throw new NotFoundException('Conversation not found');
      }

      await tx.aISuggestion.updateMany({
        where: {
          userId: user.id,
          status: 'PENDING',
          message: { conversationId },
        },
        data: { status: 'EXPIRED', resolvedAt: new Date() },
      });

      await tx.aIConversation.delete({
        where: { id: conversationId },
      });
    });

    return { deleted: true };
  }

  async sendMessage(
    keycloakId: string,
    conversationId: string,
    content: string,
    whatsapp = false,
    requestId?: string,
  ) {
    const text = content.trim();
    if (!text || text.length > 4000)
      throw new BadRequestException('Invalid message');

    const user = await this.context.getEnabledUser(keycloakId);
    const origin = whatsapp ? Origin.WHATSAPP : Origin.MANUAL;
    const where = {
      id: conversationId,
      userId: user.id,
      origin,
      ...(whatsapp && { whatsapp: { active: true, userId: user.id } }),
    };
    const conversation = await this.prisma.aIConversation.findFirst({
      where,
      include: {
        messages: {
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 12,
        },
      },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');

    // Each delivery key owns a user/assistant pair. The first insert claims it before any domain write.
    const messageId = (role: string) =>
      requestId
        ? createHash('sha256')
            .update(
              JSON.stringify([
                user.id,
                conversationId,
                origin,
                requestId,
                role,
              ]),
            )
            .digest('hex')
        : undefined;
    const userId = messageId('USER');
    const assistantId = messageId('ASSISTANT');
    const replay = async () => {
      if (!userId || !assistantId) return null;
      const userMessage = await this.prisma.aIMessage.findUnique({
        where: { id: userId, conversationId, role: 'USER' },
      });
      if (!userMessage) return null;
      if (text !== userMessage.content)
        throw new ConflictException(
          'Este identificador já foi usado para outra mensagem.',
        );
      const assistantMessage = await this.prisma.aIMessage.findUnique({
        where: { id: assistantId, conversationId, role: 'ASSISTANT' },
        include: { suggestions: true },
      });
      if (!assistantMessage)
        throw new ConflictException('A mensagem ainda está sendo processada.');
      return { userMessage, assistantMessage, activityCreated: false };
    };

    const previous = await replay();
    if (previous) return previous;
    const history: LLMMessage[] = [...conversation.messages]
      .reverse()
      .map((message) => ({
        role: message.role === 'USER' ? 'user' : 'assistant',
        content: message.content,
      }));
    const explicit = parseExplicitCreation(text, user.timezone, history);
    const send = async () => {
      const committed = await replay();
      if (committed) return committed;
      let suggestions: Prisma.AISuggestionUncheckedCreateWithoutMessageInput[] =
        [];
      let response =
        explicit && 'clarification' in explicit ? explicit.clarification : '';
      if (!explicit) {
        const context = await this.context.buildContext(keycloakId);
        const result = await this.generate(
          context,
          text,
          history,
          false,
          whatsapp,
        );
        suggestions = this.prepareSuggestions(
          context,
          whatsapp ? result.suggestions.slice(0, 3) : result.suggestions,
        );
        response = result.content;
      }

      try {
        return await this.prisma.$transaction(async (tx) => {
          if (!(await tx.aIConversation.findFirst({ where })))
            throw new NotFoundException('Conversation not found');
          const userMessage = await tx.aIMessage.create({
            data: { id: userId, conversationId, role: 'USER', content: text },
          });

          const activity =
            explicit && 'activity' in explicit ? explicit.activity : null;
          let content = response;
          if (activity) {
            const warnings = await this.actions.createExplicit(
              tx,
              keycloakId,
              user,
              activity,
              origin,
            );
            content = [
              describeCreation(activity, user.timezone),
              ...warnings,
            ].join('\n');
          }
          const assistantMessage = await tx.aIMessage.create({
            data: {
              id: assistantId,
              conversationId,
              role: 'ASSISTANT',
              content,
              createdAt: new Date(userMessage.createdAt.getTime() + 1),
              suggestions: { create: suggestions },
            },
            include: { suggestions: true },
          });

          await tx.aIConversation.update({
            where: { id: conversationId },
            data: {
              updatedAt: assistantMessage.createdAt,
              ...(conversation.messages.length === 0 &&
              conversation.title === 'Nova conversa'
                ? { title: text.slice(0, 80) }
                : {}),
            },
          });

          return {
            userMessage,
            assistantMessage,
            activityCreated: Boolean(activity),
          };
        });
      } catch (error) {
        if (
          requestId &&
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          const committed = await replay();
          if (committed) return committed;
        }
        throw error;
      }
    };
    return explicit
      ? send()
      : this.rateLimit.withConversationLease(conversationId, send);
  }

  async listDashboardSuggestions(keycloakId: string) {
    const user = await this.context.getEnabledUser(keycloakId);
    const { items } = await this.dashboard.collect(user.id, user.timezone);
    return items;
  }

  async generateDashboardSuggestions(keycloakId: string) {
    const user = await this.context.getEnabledUser(keycloakId);
    const current = await this.dashboard.collect(user.id, user.timezone);
    if (current.items.length >= dashboardLimit) return current.items;

    const lease = await this.dashboard.claim(user.id);
    if (!lease) return current.items;

    try {
      const available = await this.dashboard.collect(user.id, user.timezone);
      const slots = dashboardLimit - available.items.length;
      if (!slots) return available.items;
      const context = await this.context.buildContext(keycloakId);
      const exclusions = [...available.keys]
        .slice(-20)
        .filter((key) => key.length <= 240);
      const result = await this.generate(
        context,
        `Gere no máximo ${slots} sugestões contextualizadas e independentes para preencher as vagas do painel. Priorize o que ajuda hoje. Cada sugestão deve fazer sentido sem o texto introdutório. Evite ações já realizadas e propostas equivalentes às pendentes, aceitas ou rejeitadas recentemente. Ações a evitar: ${JSON.stringify(exclusions)}`,
        [],
        true,
      );
      const proposals = this.prepareSuggestions(context, result.suggestions);
      return await this.dashboard.publish(
        user.id,
        user.timezone,
        lease,
        proposals,
      );
    } finally {
      await this.dashboard.release(lease);
    }
  }

  private async generate(
    context: Awaited<ReturnType<AIContextService['buildContext']>>,
    text: string,
    history: LLMMessage[],
    dashboard = false,
    whatsapp = false,
  ) {
    await this.rateLimit.consume(context.userId, dashboard);
    const external = providerContext(context.data, text, history);
    const response = await this.llm.generate([
      {
        role: 'system',
        content: whatsapp
          ? `${ASSISTANT_PROMPT}
Canal WhatsApp: responda de forma curta e gere até três propostas. Mostre só datas futuras. Quando pedirem para criar, inclua o payload da ação.`
          : ASSISTANT_PROMPT,
      },
      ...external.messages,
    ]);

    const normalized = response
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '');

    let parsed: unknown;

    try {
      parsed = JSON.parse(normalized);
    } catch {
      throw new BadGatewayException('AI returned invalid JSON');
    }

    const result = aiResponseSchema.safeParse(parsed);

    if (!result.success) {
      throw new BadGatewayException(
        'AI returned an invalid response structure',
      );
    }

    return external.restore(result.data);
  }

  private prepareSuggestions(
    context: Awaited<ReturnType<AIContextService['buildContext']>>,
    suggestions: AISuggestionResponse[],
  ): Prisma.AISuggestionUncheckedCreateWithoutMessageInput[] {
    const tasks = new Map(
      context.data.tasks.map((task) => [task.id, task.title]),
    );
    const habits = new Map(
      context.data.habits.map((habit) => [habit.id, habit.name]),
    );
    const goals = new Map(
      context.data.goals.map((goal) => [goal.id, goal.title]),
    );
    const events = new Map(
      context.data.events.map((event) => [event.id, event]),
    );
    const entries = new Map(
      context.data.calendarEntries.map((entry) => [entry.id, entry]),
    );
    const label = (ref: {
      taskId?: string | null;
      habitId?: string | null;
      goalId?: string | null;
    }) =>
      ref.taskId
        ? tasks.get(ref.taskId)
        : ref.habitId
          ? habits.get(ref.habitId)
          : ref.goalId
            ? goals.get(ref.goalId)
            : undefined;

    return suggestions.flatMap((suggestion) => {
      const parsed = aiActionSchema.safeParse({
        type: suggestion.type,
        taskId: suggestion.taskId,
        payload: suggestion.payload,
      });
      if (!parsed.success) return [];
      const action = parsed.data;
      const labels: string[] = [];
      let originalPeriod:
        { startsAt: string; endsAt: string; revision: number } | undefined;
      if (action.taskId) {
        const name = tasks.get(action.taskId);
        if (!name) return [];
        labels.push(name);
      }
      if (action.type === 'DAILY_PLAN' || action.type === 'WEEKLY_PLAN') {
        for (const block of action.payload.blocks) {
          const name = label(block);
          if (!name) return [];
          labels.push(name);
        }
      }
      if (action.type === 'RESCHEDULE') {
        const { kind, id } = action.payload;
        const item = kind === 'event' ? events.get(id) : entries.get(id);
        const name = item && ('title' in item ? item.title : label(item));
        if (!item || !name) return [];
        labels.push(name);
        originalPeriod = {
          startsAt: item.startsAt.toISOString(),
          endsAt: item.endsAt.toISOString(),
          revision: item.revision,
        };
      }
      return [
        {
          ...suggestion,
          payload: action.payload,
          evidence: { labels, ...(originalPeriod && { originalPeriod }) },
          userId: context.userId,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      ];
    });
  }

  async listSuggestions(keycloakId: string) {
    const user = await this.context.getUser(keycloakId);

    await this.prisma.aISuggestion.updateMany({
      where: {
        userId: user.id,
        status: 'PENDING',
        expiresAt: { lte: new Date() },
      },
      data: {
        status: 'EXPIRED',
        resolvedAt: new Date(),
      },
    });

    return this.prisma.aISuggestion.findMany({
      where: {
        userId: user.id,
      },
      orderBy: {
        createdAt: 'desc',
      },
      take: 100,
    });
  }
}
