import {
  Controller,
  Get,
  Patch,
  Body,
} from '@nestjs/common';

import { UsersService } from './users.service.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';
import { UpdateUserPreferencesDto } from './dtos/update-user-preferences.dto.js';

@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
  ) {}

  @Get('me')
  async getMe(
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.usersService.syncUser(user);
  }

  @Patch('me/preferences')
  async updatePreferences(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateUserPreferencesDto,
  ) {
    return this.usersService.updatePreferences(
      user,
      dto,
    );
  }
}