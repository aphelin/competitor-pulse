import { INestApplication } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import { AppConfigService } from './config/app-config.service';

export function configureNestApp(app: INestApplication, config: AppConfigService): void {
  const httpServer = app.getHttpAdapter().getInstance() as { disable?: (setting: string) => void };
  httpServer.disable?.('x-powered-by');

  app.useLogger(app.get(Logger));
  app.setGlobalPrefix('api');
  app.enableCors({
    origin: config.corsOrigin
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  });
  app.enableShutdownHooks();
}
