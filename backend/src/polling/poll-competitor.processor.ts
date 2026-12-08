import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, OnModuleDestroy } from '@nestjs/common';
import { DelayedError, Job } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { DI_TOKENS, DOMAIN_CONSTANTS, QUEUE_NAMES } from '../common/constants';
import { extractErrorMessage } from '../common/error-utils';
import { CompetitorRepository } from '../database/repositories/competitor.repository';
import { ListingSourcePort } from '../listing-source/listing-source.port';
import { RateLimiter } from '../rate-limit/rate-limiter.interface';
import { SummarizationQueueService } from '../summarization/summarization-queue.service';
import { PollIngestionService } from './poll-ingestion.service';
import { PollCompetitorJobData } from './poll-queue.service';

@Processor(QUEUE_NAMES.POLL_COMPETITOR, {
  concurrency: DOMAIN_CONSTANTS.POLL_CONCURRENCY,
})
export class PollCompetitorProcessor extends WorkerHost implements OnModuleDestroy {
  constructor(
    private readonly competitorRepo: CompetitorRepository,
    private readonly ingestionService: PollIngestionService,
    @Inject(DI_TOKENS.LISTING_SOURCE_CLIENT)
    private readonly listingSource: ListingSourcePort,
    @Inject(DI_TOKENS.RATE_LIMITER)
    private readonly rateLimiter: RateLimiter,
    private readonly summarizationQueue: SummarizationQueueService,
    private readonly logger: PinoLogger,
  ) {
    super();
    this.logger.setContext(PollCompetitorProcessor.name);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
    }
  }

  @OnWorkerEvent('error')
  onWorkerError(error: Error): void {
    this.logger.warn({ err: extractErrorMessage(error) }, 'Poll worker error');
  }

  @OnWorkerEvent('failed')
  onJobFailed(job: Job<PollCompetitorJobData> | undefined, error: Error): void {
    this.logger.warn(
      { jobId: job?.id, competitorId: job?.data?.competitorId, err: extractErrorMessage(error) },
      'Poll job failed',
    );
  }

  private addDelayJitter(baseMs: number): number {
    const jitter = Math.floor(Math.random() * DOMAIN_CONSTANTS.POLL_DELAY_JITTER_MS);
    return baseMs + jitter;
  }

  async process(job: Job<PollCompetitorJobData>, token?: string): Promise<void> {
    const { competitorId } = job.data;

    // Acquire rate-limit slot BEFORE querying Postgres to prevent O(N^2) DB churn during rate-limiting
    const rateDecision = await this.rateLimiter.tryAcquire();
    if (!rateDecision.allowed) {
      await job.moveToDelayed(Date.now() + this.addDelayJitter(rateDecision.retryAfterMs), token);
      throw new DelayedError();
    }

    const competitor = await this.competitorRepo.findActiveById(competitorId);
    if (!competitor) {
      return;
    }

    const fetchStartedAt = new Date();
    const fetchResult = await this.listingSource.fetchListing(competitorId);

    if (fetchResult.kind === 'RATE_LIMITED') {
      await this.rateLimiter.pauseGlobally(fetchResult.retryAfterMs);
      const priorDelays = job.data.rateLimitDelays ?? 0;
      if (priorDelays < DOMAIN_CONSTANTS.POLL_RATE_LIMIT_MAX_DELAYS) {
        await job.updateData({
          ...job.data,
          rateLimitDelays: priorDelays + 1,
        });
        await job.moveToDelayed(
          Date.now() + this.addDelayJitter(fetchResult.retryAfterMs),
          token,
        );
        throw new DelayedError();
      }
    }

    const persisted = await this.ingestionService.ingestFetchResult({
      competitorId,
      fetchStartedAt,
      fetchedAt: new Date(),
      fetchResult,
    });

    if (persisted && persisted.decision.shouldEnqueueSummary) {
      try {
        await this.summarizationQueue.enqueueSnapshot(persisted.snapshot.id);
      } catch (error: unknown) {
        this.logger.warn(
          {
            snapshotId: persisted.snapshot.id,
            competitorId,
            err: extractErrorMessage(error, 'Unknown queue error'),
          },
          'Failed to enqueue summary job immediately; outbox sweeper will recover it',
        );
      }
    }
  }
}
