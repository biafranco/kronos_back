import {
  Body,
  Controller,
  Post,
} from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';

import { OnboardingService } from './onboarding.service.js';
import { CompleteOnboardingDto } from './dtos/complete-onboarding.dto.js';

@Controller('onboarding')
export class OnboardingController {
  constructor(
    private readonly onboardingService: OnboardingService,
  ) {}

  @Post()
  complete(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CompleteOnboardingDto,
  ) {
    return this.onboardingService.complete(user.sub, dto);
  }
}