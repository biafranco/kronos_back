import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';

import { JwtGuard } from '../auth/guards/jwt/jwt.guard.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';

import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';

import { CalendarService } from './calendar.service.js';

import {
  CalendarQueryDto,
  CreateCalendarEntryDto,
  UpdateCalendarEntryDto,
} from './dtos/calendar.dto.js';

@Controller('calendar')
@UseGuards(JwtGuard)
export class CalendarController {
  constructor(
    private readonly calendarService: CalendarService,
  ) {}

  @Get()
  findAll(
    @CurrentUser() user: AuthenticatedUser,
    @Query() dto: CalendarQueryDto,
  ) {
    return this.calendarService.findAll(
      user.sub,
      dto,
    );
  }

  @Post('entries')
  createEntry(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateCalendarEntryDto,
  ) {
    return this.calendarService.createEntry(
      user.sub,
      dto,
    );
  }

  @Patch('entries/:id')
  updateEntry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateCalendarEntryDto,
  ) {
    return this.calendarService.updateEntry(
      user.sub,
      id,
      dto,
    );
  }

  @Delete('entries/:id')
  removeEntry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.calendarService.removeEntry(
      user.sub,
      id,
    );
  }
}