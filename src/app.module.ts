import { Module } from '@nestjs/common';
import { AIModule } from './ai/ai.module.js';
import { WhatsAppModule } from './whatsapp/whatsapp.module.js';
import { SocialModule } from './social/social.module.js';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './auth/auth.module.js';
import { UsersModule } from './users/users.module.js';
import { OnboardingModule } from './onboarding/onboarding.module.js';
import { CategoriesModule } from './categories/categories.module.js';
import { TasksModule } from './tasks/tasks.module.js';
import { FocusModule } from './focus/focus.module.js';
import { HabitsModule } from './habits/habits.module.js';
import { GoalsModule } from './goals/goals.module.js';
import { EventsModule } from './events/events.module.js';
import { CalendarModule } from './calendar/calendar.module.js';
import { GamificationModule } from './gamification/gamification.module.js';
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    PrismaModule,
    AuthModule,
    UsersModule,
    OnboardingModule,
    CategoriesModule,
    TasksModule,
    FocusModule,
    HabitsModule,
    GoalsModule,
    EventsModule,
    CalendarModule,
    GamificationModule,
    AIModule,
    WhatsAppModule,
    SocialModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
