import { Global, Module } from '@nestjs/common';
import Redis from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import { DI_TOKENS, DOMAIN_CONSTANTS } from '../common/constants';
import { extractErrorMessage } from '../common/error-utils';
import { AppConfigService } from '../config/app-config.service';
import { RedisInfraService } from './redis-infra.service';
import { RedisRateLimiterService } from './redis-rate-limiter.service';

@Global()
@Module({
  providers: [
    {
      provide: DI_TOKENS.REDIS_CLIENT,
      inject: [AppConfigService, PinoLogger],
      useFactory: (config: AppConfigService, logger: PinoLogger): Redis => {
        logger.setContext('RedisClient');
        const client = new Redis({
          host: config.redisHost,
          port: config.redisPort,
          maxRetriesPerRequest: DOMAIN_CONSTANTS.REDIS_MAX_RETRIES_PER_REQUEST,
          enableReadyCheck: true,
        });
        client.on('error', (error: unknown) => {
          logger.warn({ err: extractErrorMessage(error) }, 'Redis client error');
        });
        return client;
      },
    },
    RedisInfraService,
    {
      provide: DI_TOKENS.REDIS_INFRA,
      useExisting: RedisInfraService,
    },
    RedisRateLimiterService,
    {
      provide: DI_TOKENS.RATE_LIMITER,
      useExisting: RedisRateLimiterService,
    },
  ],
  exports: [DI_TOKENS.RATE_LIMITER, DI_TOKENS.REDIS_INFRA],
})
export class RateLimitModule {}
