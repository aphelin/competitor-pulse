import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';
import { DOMAIN_CONSTANTS } from '../common/constants';
import { AppConfigModule } from '../config/config.module';
import { AppConfigService } from '../config/app-config.service';

const REDACTED_PATHS = [
  'apiKey',
  'secretKey',
  'authorization',
  'authHeader',
  '["x-api-key"]',
  '["x-goog-api-key"]',
  '*.apiKey',
  '*.secretKey',
  '*.authorization',
  '*.authHeader',
  '*["x-api-key"]',
  '*["x-goog-api-key"]',
  '*.headers.authorization',
  '*.headers["x-api-key"]',
  '*.headers["x-goog-api-key"]',
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.headers["x-goog-api-key"]',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
];

@Module({
  imports: [
    LoggerModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        pinoHttp: {
          level: config.isTest ? 'silent' : config.logLevel,
          redact: {
            paths: REDACTED_PATHS,
            censor: '[REDACTED]',
          },
          genReqId: (req) => {
            const existing = req.headers['x-request-id'];
            if (
              typeof existing === 'string' &&
              DOMAIN_CONSTANTS.REQUEST_ID_PATTERN.test(existing)
            ) {
              return existing;
            }
            return randomUUID();
          },
          transport:
            config.nodeEnv === 'development'
              ? {
                  target: 'pino-pretty',
                  options: {
                    singleLine: true,
                    colorize: true,
                    translateTime: 'SYS:HH:MM:ss.l',
                  },
                }
              : undefined,
        },
      }),
    }),
  ],
})
export class LoggingModule {}
