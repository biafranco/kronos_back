import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { FocusController } from './focus.controller.js';
import { FocusService } from './focus.service.js';

@Module({
  imports: [AuthModule],
  controllers: [FocusController],
  providers: [FocusService],
  exports: [FocusService],
})
export class FocusModule {}