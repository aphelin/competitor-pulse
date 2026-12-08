import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QUEUE_NAMES } from '../common/constants';
import { ListingSourceModule } from '../listing-source/listing-source.module';
import { SummarizationModule } from '../summarization/summarization.module';
import { PollCompetitorProcessor } from './poll-competitor.processor';
import { PollIngestionService } from './poll-ingestion.service';
import { PollQueueService } from './poll-queue.service';
import { PollSchedulerService } from './poll-scheduler.service';

@Module({
  imports: [
    BullModule.registerQueue({ name: QUEUE_NAMES.POLL_COMPETITOR }),
    ListingSourceModule,
    SummarizationModule,
  ],
  providers: [
    PollIngestionService,
    PollQueueService,
    PollSchedulerService,
    PollCompetitorProcessor,
  ],
  exports: [PollQueueService, PollSchedulerService],
})
export class PollingModule {}
