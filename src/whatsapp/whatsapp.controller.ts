import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Logger,
  Post,
  Query,
  Req,
  UseGuards,
  type RawBodyRequest,
} from '@nestjs/common';
import { IsString, MaxLength } from 'class-validator';
import type { FastifyRequest } from 'fastify';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { JwtGuard } from '../auth/guards/jwt/jwt.guard.js';
import type { AuthenticatedUser } from '../auth/types/authenticated-user.type.js';
import { WhatsAppLinkService } from './whatsapp-link.service.js';
import { WhatsAppMetaService } from './whatsapp-meta.service.js';
import { WhatsAppService } from './whatsapp.service.js';

class LinkPhoneDto {
  @IsString()
  @MaxLength(32)
  phone!: string;
}

@Controller('whatsapp')
export class WhatsAppController {
  private readonly logger = new Logger(WhatsAppController.name);
  constructor(
    private readonly meta: WhatsAppMetaService,
    private readonly service: WhatsAppService,
    private readonly link: WhatsAppLinkService,
  ) {}

  @Get('webhook')
  @Header('Content-Type', 'text/plain')
  verify(
    @Query('hub.mode') mode: unknown,
    @Query('hub.verify_token') token: unknown,
    @Query('hub.challenge') challenge: unknown,
  ) {
    return this.meta.challenge(mode, token, challenge);
  }

  @Post('webhook')
  @HttpCode(200)
  async receive(
    @Req() request: RawBodyRequest<FastifyRequest>,
    @Headers('x-hub-signature-256') signature?: string,
  ) {
    this.logger.log({
      event: 'webhook_post',
      rawBodyPresent: Buffer.isBuffer(request.rawBody),
      signaturePresent: typeof signature === 'string',
    });
    await this.service.enqueue(
      this.meta.read(request.rawBody, signature, request.body),
    );
    return { received: true };
  }

  @Get('connection')
  @Header('Cache-Control', 'no-store')
  @UseGuards(JwtGuard)
  connection(@CurrentUser() user: AuthenticatedUser) {
    return this.link.status(user.sub);
  }

  @Post('connection/code')
  @UseGuards(JwtGuard)
  @Header('Cache-Control', 'no-store')
  generate(@CurrentUser() user: AuthenticatedUser, @Body() body: LinkPhoneDto) {
    return this.link.generate(user.sub, body.phone);
  }

  @Delete('connection')
  @UseGuards(JwtGuard)
  unlink(@CurrentUser() user: AuthenticatedUser) {
    return this.link.unlink(user.sub);
  }

  @Get('history')
  @UseGuards(JwtGuard)
  @Header('Cache-Control', 'no-store')
  history(@CurrentUser() user: AuthenticatedUser) {
    return this.link.history(user.sub);
  }
}
