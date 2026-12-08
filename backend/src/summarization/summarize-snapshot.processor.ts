import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { DelayedError, Job } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { DOMAIN_CONSTANTS, QUEUE_NAMES } from '../common/constants';
import { extractErrorMessage } from '../common/error-utils';
import { AppConfigService } from '../config/app-config.service';
import { SnapshotSummarizationService } from './snapshot-summarization.service';
import { SummarizeSnapshotJobData } from './summarization-queue.service';

@Processor(QUEUE_NAMES.SUMMARIZE_SNAPSHOT, {
  concurrency: DOMAIN_CONSTANTS.LLM_DEFAULT_CONCURRENCY,
})
export class SummarizeSnapshotProcessor
  extends WorkerHost
  implements OnApplicationBootstrap, OnModuleDestroy
{
  constructor(
    private readonly summarizationService: SnapshotSummarizationService,
    private readonly config: AppConfigService,
    private readonly logger: PinoLogger,
  ) {
    super();
    this.logger.setContext(SummarizeSnapshotProcessor.name);
  }

  onApplicationBootstrap(): void {
    if (this.worker) {
      this.worker.concurrency = this.config.llmConcurrency;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
    }
  }

  @OnWorkerEvent('error')
  onWorkerError(error: Error): void {
    this.logger.warn({ err: extractErrorMessage(error) }, 'Summarization worker error');
  }

  @OnWorkerEvent('failed')
  onJobFailed(job: Job<SummarizeSnapshotJobData> | undefined, error: Error): void {
    this.logger.warn(
      { jobId: job?.id, snapshotId: job?.data?.snapshotId, err: extractErrorMessage(error) },
      'Summarization job failed',
    );
  }

  private addCircuitDeferJitter(baseMs: number): number {
    const jitter = Math.floor(Math.random() * DOMAIN_CONSTANTS.LLM_CB_DEFER_JITTER_MS);
    return baseMs + jitter;
  }

  async process(job: Job<SummarizeSnapshotJobData>, token?: string): Promise<void> {
    const maxAttempts = job.opts.attempts ?? 1;
    const isFinalAttempt = job.attemptsMade + 1 >= maxAttempts;
    const circuitOpenDelays = job.data.circuitOpenDelays ?? 0;

    const result = await this.summarizationService.summarizeSnapshot({
      snapshotId: job.data.snapshotId,
      isFinalAttempt,
      circuitOpenDelays,
    });

    if (result.status === 'DEFER_CIRCUIT_OPEN') {
      const delayMs = this.addCircuitDeferJitter(this.config.llmCircuitBreakerResetTimeoutMs);
      await job.updateData({
        ...job.data,
        circuitOpenDelays: circuitOpenDelays + 1,
      });
      await job.moveToDelayed(Date.now() + delayMs, token);
      throw new DelayedError();
    }
  }
}
