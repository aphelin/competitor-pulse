import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureNestApp } from './bootstrap';
import { AppConfigService } from './config/app-config.service';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get(AppConfigService);
  configureNestApp(app, config);

  await app.listen(config.port);
  app.get(Logger).log(`CompetitorPulse backend listening on port ${config.port}`);
}

void bootstrap();
