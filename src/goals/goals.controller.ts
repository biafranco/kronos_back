import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
} from '@nestjs/common';

import { ArchivedPageDto } from '../shared/dtos/archived-page.dto.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';

import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';

import { GoalsService } from './goals.service.js';

import {
  CreateGoalDto,
  UpdateGoalDto,
  CompleteGoalDto,
  CreateMilestoneDto,
  UpdateMilestoneDto,
} from './dtos/goal.dto.js';

@Controller('goals')
export class GoalsController {
  constructor(
    private readonly goalsService: GoalsService,
  ) {}

  @Get()
  findAll(@CurrentUser() user: AuthenticatedUser, @Query() query: ArchivedPageDto) {
    return query.history === 'archived'
      ? this.goalsService.findArchived(user.sub, query)
      : this.goalsService.findAll(user.sub);
  }

  @Get(':id')
  findOne(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.goalsService.findOne(user.sub, id);
  }

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateGoalDto,
  ) {
    return this.goalsService.create(user.sub, dto);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateGoalDto,
  ) {
    return this.goalsService.update(
      user.sub,
      id,
      dto,
    );
  }

  @Patch(':id/complete')
  complete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CompleteGoalDto,
  ) {
    return this.goalsService.complete(
      user.sub,
      id,
      dto.completed,
    );
  }

  @Delete(':id')
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.goalsService.remove(user.sub, id);
  }

  @Post(':id/milestones')
  createMilestone(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CreateMilestoneDto,
  ) {
    return this.goalsService.createMilestone(
      user.sub,
      id,
      dto,
    );
  }

  @Patch(':id/milestones/:milestoneId')
  updateMilestone(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('milestoneId') milestoneId: string,
    @Body() dto: UpdateMilestoneDto,
  ) {
    return this.goalsService.updateMilestone(
      user.sub,
      id,
      milestoneId,
      dto,
    );
  }

  @Delete(':id/milestones/:milestoneId')
  removeMilestone(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('milestoneId') milestoneId: string,
  ) {
    return this.goalsService.removeMilestone(
      user.sub,
      id,
      milestoneId,
    );
  }
}