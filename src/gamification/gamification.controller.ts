import { HistoryPageDto } from '../shared/dtos/history-page.dto.js';

import { Controller, Get, Query, Post, HttpCode } from '@nestjs/common';

import { GamificationService } from './gamification.service.js';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';

@Controller('gamification')
export class GamificationController {
  constructor(private readonly gamificationService: GamificationService) {}

  @Get('overview')
  getOverview(@CurrentUser() user: AuthenticatedUser) {
    return this.gamificationService.getOverview(user.sub);
  }

  @Post('overview')
  @HttpCode(200)
  synchronize(@CurrentUser() user: AuthenticatedUser) {
    return this.gamificationService.getOverview(user.sub, true);
  }

  @Get('experience')
  getExperienceHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Query() page: HistoryPageDto,
  ) {
    return this.gamificationService.getExperienceHistory(user.sub, page);
  }
}
