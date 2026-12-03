import { Module } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { JwtGuard } from './guards/jwt/jwt.guard.js';

@Module({
  providers: [AuthService, JwtGuard],
  exports: [AuthService, JwtGuard],
})
export class AuthModule {}