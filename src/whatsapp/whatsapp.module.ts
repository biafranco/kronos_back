import { Module } from '@nestjs/common';
import { AIModule } from '../ai/ai.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { CalendarModule } from '../calendar/calendar.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { WhatsAppController } from './whatsapp.controller.js';
import { WhatsAppLinkService } from './whatsapp-link.service.js';
import { WhatsAppMetaService } from './whatsapp-meta.service.js';
import { WhatsAppService } from './whatsapp.service.js';

@Module({
  imports: [AIModule, AuthModule, CalendarModule, PrismaModule],
  controllers: [WhatsAppController],
  providers: [WhatsAppMetaService, WhatsAppLinkService, WhatsAppService],
})
export class WhatsAppModule {}
