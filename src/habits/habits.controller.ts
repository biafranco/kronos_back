import {
  Controller,
  Get,
  Post,
  Patch,
  Put,
  Delete,
  Param,
  Body,
  Query,
} from '@nestjs/common';

import { ArchivedPageDto } from '../shared/dtos/archived-page.dto.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';

import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';

import { HabitsService } from './habits.service.js';

import {
  CreateHabitDto,
  UpdateHabitDto,
  UpsertHabitLogDto,
} from './dtos/habit.dto.js';

@Controller('habits')
export class HabitsController {
  constructor(
    private readonly habitsService: HabitsService,
  ) {}

  @Get()
  findAll(@CurrentUser() user: AuthenticatedUser, @Query() query: ArchivedPageDto) {
    return query.history === 'archived'
      ? this.habitsService.findArchived(user.sub, query)
      : this.habitsService.findAll(user.sub);
  }

  @Get(':id')
  findOne(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.habitsService.findOne(user.sub, id);
  }

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateHabitDto,
  ) {
    return this.habitsService.create(user.sub, dto);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateHabitDto,
  ) {
    return this.habitsService.update(
      user.sub,
      id,
      dto,
    );
  }

  @Put(':id/logs/:date')
  upsertLog(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('date') date: string,
    @Body() dto: UpsertHabitLogDto,
  ) {
    return this.habitsService.upsertLog(
      user.sub,
      id,
      date,
      dto,
    );
  }

  @Delete(':id')
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.habitsService.remove(user.sub, id);
  }
}