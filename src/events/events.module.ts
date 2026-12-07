import { Module } from '@nestjs/common';

import { CalendarModule } from '../calendar/calendar.module.js';
import { AuthModule } from '../auth/auth.module.js';

import { EventsService } from './events.service.js';
import { EventsController } from './events.controller.js';

@Module({
  imports: [AuthModule, CalendarModule],
  controllers: [EventsController],
  providers: [EventsService],
  exports: [EventsService],
})
export class EventsModule {}
