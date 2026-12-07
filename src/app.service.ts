import { PrismaService } from './prisma/prisma.service.js';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';

@Injectable()
export class AppService {
  constructor(private readonly prisma: PrismaService) {}

  async readiness() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { status: 'ready' };
    } catch {
      throw new ServiceUnavailableException('Serviço indisponível.');
    }
  }

  getHello(): string {
    return 'Hello World!';
  }
}
