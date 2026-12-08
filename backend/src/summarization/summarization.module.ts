import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QUEUE_NAMES } from '../common/constants';
import { LlmModule } from '../llm/llm.module';
import { OutboxSweeperService } from './outbox-sweeper.service';
import { SnapshotSummarizationService } from './snapshot-summarization.service';
import { SummarizationQueueService } from './summarization-queue.service';
import { SummarizeSnapshotProcessor } from './summarize-snapshot.processor';

@Module({
  imports: [
    BullModule.registerQueue({ name: QUEUE_NAMES.SUMMARIZE_SNAPSHOT }),
    LlmModule,
  ],
  providers: [
    SnapshotSummarizationService,
    SummarizationQueueService,
    SummarizeSnapshotProcessor,
    OutboxSweeperService,
  ],
  exports: [SummarizationQueueService, OutboxSweeperService],
})
export class SummarizationModule {}
