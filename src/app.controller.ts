import { PublicRoute } from './auth/decorators/public-route.js';
import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service.js';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @PublicRoute()
  @Get('ready')
  readiness() {
    return this.appService.readiness();
  }

  @PublicRoute()
  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
}
