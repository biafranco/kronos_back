import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import { configureHttp } from './configure-http.js';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ bodyLimit: 1024 * 1024 }),
    { rawBody: true },
  );

  configureHttp(app);
  app.enableShutdownHooks();
  await app.listen(
    Number(process.env.PORT || 3001),
    '0.0.0.0',
  );
}

void bootstrap();
