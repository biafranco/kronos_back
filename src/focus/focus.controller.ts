import { HistoryPageDto } from '../shared/dtos/history-page.dto.js';
import {
  Controller,
  Get,
  Query,
  Post,
  Patch,
  Body,
  Param,
} from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';

import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';

import { FocusService } from './focus.service.js';
import { CreateFocusSessionDto } from './dtos/create-focus-session.dto.js';

@Controller('focus')
export class FocusController {
  constructor(private readonly focusService: FocusService) {}

  @Get('sessions')
  findAll(@CurrentUser() user: AuthenticatedUser, @Query() page: HistoryPageDto) {
    return this.focusService.findAll(user.sub, page);
  }

  @Get('active')
  findActive(@CurrentUser() user: AuthenticatedUser) {
    return this.focusService.findActive(user.sub);
  }

  @Post('sessions')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateFocusSessionDto,
  ) {
    return this.focusService.create(user.sub, dto);
  }

  @Patch('sessions/:id/resume')
  resume(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.focusService.resume(user.sub, id);
  }

  @Patch('sessions/:id/pause')
  pause(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.focusService.pause(user.sub, id);
  }

  @Patch('sessions/:id/complete')
  complete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.focusService.complete(user.sub, id);
  }

  @Patch('sessions/:id/cancel')
  cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.focusService.cancel(user.sub, id);
  }
}