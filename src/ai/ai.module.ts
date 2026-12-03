import { DashboardSuggestionsService } from './services/dashboard-suggestions.service.js';
import { AIRateLimitService } from './services/ai-rate-limit.service.js';
import { AIActionService } from './services/ai-action.service.js';
import { TasksModule } from '../tasks/tasks.module.js';
import { HabitsModule } from '../habits/habits.module.js';
import { GoalsModule } from '../goals/goals.module.js';
import { EventsModule } from '../events/events.module.js';
import { CalendarModule } from '../calendar/calendar.module.js';
import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';

import { AIController } from './ai.controller.js';
import { AIService } from './ai.service.js';

import { LLMService } from './services/llm.service.js';

import { AIContextService } from './services/ai-context.service.js';

@Module({
  imports: [
    AuthModule,
    TasksModule,
    HabitsModule,
    GoalsModule,
    EventsModule,
    CalendarModule,
    PrismaModule,
  ],
  controllers: [AIController],
  providers: [
    AIService,
    LLMService,
    AIContextService,
    AIRateLimitService,
    AIActionService,
    DashboardSuggestionsService,
  ],
  exports: [AIService, LLMService, AIActionService],
})
export class AIModule {}
