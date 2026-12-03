
import {
  Controller,
  Get,
  UseGuards,
} from '@nestjs/common';

import { GamificationService } from './gamification.service.js';

import { JwtGuard } from '../auth/guards/jwt/jwt.guard.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';

@Controller('gamification')
@UseGuards(JwtGuard)
export class GamificationController {
  constructor(
    private readonly gamificationService: GamificationService,
  ) {}

  @Get('overview')
  getOverview(
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.gamificationService.getOverview(user.sub);
  }

  @Get('experience')
  getExperienceHistory(
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.gamificationService.getExperienceHistory(
      user.sub,
    );
  }
}
