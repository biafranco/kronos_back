import { HistoryPageDto } from '../shared/dtos/history-page.dto.js';
import {
  Controller,
  Get,
  Query,
  Post,
  Delete,
  Param,
  Body,
  ParseUUIDPipe,
} from '@nestjs/common';


import { CurrentUser } from '../auth/decorators/current-user.decorator.js';

import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';

import { AIActionService } from './services/ai-action.service.js';
import { AIService } from './ai.service.js';

import {
  CreateConversationDto,
  SendMessageDto,
} from './dtos/send-message.dto.js';

@Controller('ai')
export class AIController {
  constructor(
    private readonly aiService: AIService,
    private readonly actions: AIActionService,
  ) {}

  @Get('conversations')
  listConversations(@CurrentUser() user: AuthenticatedUser, @Query() page: HistoryPageDto) {
    return this.aiService.listConversations(user.sub, page);
  }

  @Post('conversations')
  createConversation(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateConversationDto,
  ) {
    return this.aiService.createConversation(user.sub, dto.title);
  }

  @Get('conversations/:id')
  getConversation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.aiService.getConversation(user.sub, id);
  }

  @Delete('conversations/:id')
  removeConversation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.aiService.removeConversation(user.sub, id);
  }

  @Post('conversations/:id/messages')
  sendMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendMessageDto,
  ) {
    return this.aiService.sendMessage(
      user.sub,
      id,
      dto.content,
      false,
      dto.requestId,
    );
  }

  @Get('suggestions')
  listSuggestions(@CurrentUser() user: AuthenticatedUser) {
    return this.aiService.listSuggestions(user.sub);
  }

  @Get('suggestions/dashboard')
  listDashboardSuggestions(@CurrentUser() user: AuthenticatedUser) {
    return this.aiService.listDashboardSuggestions(user.sub);
  }

  @Post('suggestions/dashboard')
  generateDashboardSuggestions(@CurrentUser() user: AuthenticatedUser) {
    return this.aiService.generateDashboardSuggestions(user.sub);
  }

  @Post('suggestions/:id/accept')
  acceptSuggestion(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.actions.resolve(user.sub, id, 'ACCEPTED');
  }

  @Post('suggestions/:id/reject')
  rejectSuggestion(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.actions.resolve(user.sub, id, 'REJECTED');
  }
}
