import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { CompetitorsModule } from './competitors/competitors.module';
import { AppConfigService } from './config/app-config.service';
import { AppConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { ListingSourceModule } from './listing-source/listing-source.module';
import { LlmModule } from './llm/llm.module';
import { LoggingModule } from './logging/logging.module';
import { PollingModule } from './polling/polling.module';
import { RateLimitModule } from './rate-limit/rate-limit.module';
import { SummarizationModule } from './summarization/summarization.module';

@Module({
  imports: [
    AppConfigModule,
    LoggingModule,
    DatabaseModule,
    RateLimitModule,
    BullModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        connection: {
          host: config.redisHost,
          port: config.redisPort,
        },
      }),
    }),
    ListingSourceModule,
    LlmModule,
    SummarizationModule,
    PollingModule,
    CompetitorsModule,
    HealthModule,
  ],
})
export class AppModule {}
