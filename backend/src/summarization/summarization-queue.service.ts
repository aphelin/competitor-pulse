import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  DOMAIN_CONSTANTS,
  IN_FLIGHT_JOB_STATES,
  JOB_NAMES,
  QUEUE_NAMES,
} from '../common/constants';

export interface SummarizeSnapshotJobData {
  readonly snapshotId: string;
  readonly circuitOpenDelays?: number;
}

@Injectable()
export class SummarizationQueueService {
  constructor(
    @InjectQueue(QUEUE_NAMES.SUMMARIZE_SNAPSHOT)
    private readonly queue: Queue<SummarizeSnapshotJobData>,
  ) {}

  private buildJobOptions(jobId: string, delayMs?: number) {
    return {
      jobId,
      ...(delayMs !== undefined ? { delay: delayMs } : {}),
      attempts: DOMAIN_CONSTANTS.LLM_RETRY_ATTEMPTS,
      backoff: {
        type: 'exponential' as const,
        delay: DOMAIN_CONSTANTS.LLM_RETRY_BACKOFF_MS,
      },
      removeOnComplete: DOMAIN_CONSTANTS.QUEUE_REMOVE_ON_COMPLETE,
      removeOnFail: DOMAIN_CONSTANTS.QUEUE_REMOVE_ON_FAIL,
    };
  }

  private async isJobInFlight(jobId: string): Promise<boolean> {
    const existing = await this.queue.getJob(jobId);
    if (!existing) {
      return false;
    }
    const state = await existing.getState();
    if (IN_FLIGHT_JOB_STATES.has(state)) {
      return true;
    }
    await existing.remove().catch(() => undefined);
    return false;
  }

  async enqueueSnapshot(
    snapshotId: string,
    options: { manualRetry?: boolean } = {},
  ): Promise<void> {
    const primaryJobId = `summarize_${snapshotId}`;
    const retryJobId = `summarize_retry_${snapshotId}`;

    const retryInFlight = await this.isJobInFlight(retryJobId);
    if (retryInFlight) {
      return;
    }

    const primaryInFlight = await this.isJobInFlight(primaryJobId);
    if (primaryInFlight) {
      if (!options.manualRetry) {
        return;
      }
      await this.queue.add(
        JOB_NAMES.SUMMARIZE,
        { snapshotId },
        this.buildJobOptions(retryJobId, DOMAIN_CONSTANTS.SUMMARY_MANUAL_RETRY_DELAY_MS),
      );
      return;
    }

    await this.queue.add(
      JOB_NAMES.SUMMARIZE,
      { snapshotId },
      this.buildJobOptions(primaryJobId),
    );
  }
}
