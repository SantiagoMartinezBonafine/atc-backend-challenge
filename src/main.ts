import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';

import { AppModule } from './app.module';
import { UpstreamUnavailableFilter } from './infrastructure/controllers/upstream-unavailable.filter';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ logger: process.env.NODE_ENV !== 'production' }),
  );
  app.useGlobalFilters(new UpstreamUnavailableFilter());
  app.enableShutdownHooks();
  await app.listen(3000, '0.0.0.0');
  Logger.log('API escuchando en http://0.0.0.0:3000', 'Bootstrap');
}

void bootstrap();
