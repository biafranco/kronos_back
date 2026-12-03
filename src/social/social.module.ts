import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { SocialController } from './social.controller.js';
import { SocialAccessService } from './social-access.service.js';
import { FriendsService } from './friends.service.js';
import { GroupsService } from './groups.service.js';
import { CompetitionsService } from './competitions.service.js';

@Module({
  imports: [AuthModule],
  controllers: [SocialController],
  providers: [
    SocialAccessService,
    FriendsService,
    GroupsService,
    CompetitionsService,
  ],
})
export class SocialModule {}
