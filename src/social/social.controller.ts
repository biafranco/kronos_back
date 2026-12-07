import { HistoryPageDto } from '../shared/dtos/history-page.dto.js';
import { FriendPageDto } from './friend-page.dto.js';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  CompetitionMetric,
  CompetitionStakeTarget,
  CompetitionStakeType,
  GroupRole,
  GroupVisibility,
} from '@prisma/client';
import { z } from 'zod';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';
import { SocialAccessService } from './social-access.service.js';
import { FriendsService } from './friends.service.js';
import { GroupsService } from './groups.service.js';
import { CompetitionsService } from './competitions.service.js';

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new BadRequestException('Confira os campos informados.');
  return result.data;
}
const emailQuery = z.string().trim().email().max(254);
const name = z.string().trim().min(1).max(100);
const description = z.string().trim().max(1000).optional();
const group = z.strictObject({
  name,
  description,
  visibility: z.enum(GroupVisibility),
});
const target = z.strictObject({ userId: z.uuid() });
const decision = z.strictObject({ accept: z.boolean() });
const competition = z.strictObject({
  groupId: z.uuid(),
  name,
  description,
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }),
  targetScore: z.number().int().min(1).max(1_000_000).optional(),
  rules: z
    .array(
      z.strictObject({
        metric: z.enum(CompetitionMetric),
        pointsPerUnit: z.number().int().min(1).max(1000),
        dailyCap: z.number().int().min(1).max(1_000_000).optional(),
      }),
    )
    .min(1)
    .max(Object.keys(CompetitionMetric).length),
  stakes: z
    .array(
      z.strictObject({
        type: z.enum(CompetitionStakeType),
        target: z.enum(CompetitionStakeTarget),
        description: z.string().trim().min(1).max(400),
      }),
    )
    .max(2)
    .optional(),
});

@Controller('social')
export class SocialController {
  constructor(
    private readonly access: SocialAccessService,
    private readonly friends: FriendsService,
    private readonly groups: GroupsService,
    private readonly competitions: CompetitionsService,
  ) {}

  private id(user: AuthenticatedUser) {
    return this.access.userId(user.sub);
  }

  @Get('friends')
  async listFriends(
    @CurrentUser() user: AuthenticatedUser,
    @Query() page: FriendPageDto,
  ) {
    return this.friends.list(await this.id(user), page);
  }

  @Get('people')
  async searchPeople(
    @CurrentUser() user: AuthenticatedUser,
    @Query('q') value: unknown,
  ) {
    return this.friends.search(await this.id(user), parse(emailQuery, value));
  }

  @Get('people/:id')
  async profile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.friends.profile(await this.id(user), id);
  }

  @Post('friends/requests')
  async request(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.friends.request(
      await this.id(user),
      parse(target, body).userId,
    );
  }

  @Patch('friends/requests/:id')
  async decideFriend(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.friends.decide(
      await this.id(user),
      id,
      parse(decision, body).accept ? 'ACCEPTED' : 'REJECTED',
    );
  }

  @Delete('friends/:id')
  async removeFriend(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.friends.remove(await this.id(user), id);
  }

  @Post('blocks/:id')
  async block(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.friends.block(await this.id(user), id);
  }

  @Delete('blocks/:id')
  async unblock(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.friends.unblock(await this.id(user), id);
  }

  @Get('groups')
  async listGroups(
    @CurrentUser() user: AuthenticatedUser,
    @Query() page: HistoryPageDto,
  ) {
    return this.groups.list(await this.id(user), page);
  }

  @Get('groups/public')
  async publicGroups(
    @CurrentUser() user: AuthenticatedUser,
    @Query('q') value: unknown,
  ) {
    return this.groups.search(
      await this.id(user),
      parse(z.string().trim().max(100).optional(), value),
    );
  }

  @Get('groups/:id')
  async group(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.groups.detail(await this.id(user), id);
  }

  @Post('groups')
  async createGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ) {
    return this.groups.create(await this.id(user), parse(group, body));
  }

  @Patch('groups/:id')
  async editGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.groups.edit(await this.id(user), id, parse(group, body));
  }

  @Delete('groups/:id')
  async deleteGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.groups.remove(await this.id(user), id);
  }

  @Post('groups/:id/membership')
  async joinGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.groups.join(await this.id(user), id);
  }

  @Delete('groups/:id/membership')
  async leaveGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.groups.leave(await this.id(user), id);
  }

  @Patch('groups/:id/members/:member')
  async changeRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('member', ParseUUIDPipe) member: string,
    @Body() body: unknown,
  ) {
    return this.groups.setRole(
      await this.id(user),
      id,
      member,
      parse(z.strictObject({ role: z.enum(GroupRole) }), body).role,
    );
  }

  @Delete('groups/:id/members/:member')
  async removeMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('member', ParseUUIDPipe) member: string,
  ) {
    return this.groups.removeMember(await this.id(user), id, member);
  }

  @Get('invitations')
  async invitations(@CurrentUser() user: AuthenticatedUser) {
    return this.groups.invitations(await this.id(user));
  }

  @Post('groups/:id/invitations')
  async invite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.groups.invite(
      await this.id(user),
      id,
      parse(target, body).userId,
    );
  }

  @Patch('invitations/:id')
  async decideInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.groups.decideInvite(
      await this.id(user),
      id,
      parse(decision, body).accept,
    );
  }

  @Get('competitions')
  async listCompetitions(
    @CurrentUser() user: AuthenticatedUser,
    @Query() page: HistoryPageDto,
  ) {
    return this.competitions.list(await this.id(user), page);
  }

  @Get('competitions/:id')
  async ranking(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.competitions.detail(await this.id(user), id);
  }

  @Post('competitions')
  async createCompetition(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ) {
    return this.competitions.create(
      await this.id(user),
      parse(competition, body),
    );
  }

  @Post('competitions/:id/participants')
  async participate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    parse(z.strictObject({ accepted: z.literal(true) }), body);
    return this.competitions.participate(await this.id(user), id);
  }

  @Post('competitions/:id/finalize')
  async finalizeCompetition(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.competitions.finalize(await this.id(user), id);
  }

  @Post('competitions/:id/check-ins')
  async checkIn(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.competitions.checkIn(await this.id(user), id);
  }
}
