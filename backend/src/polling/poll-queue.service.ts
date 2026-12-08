import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import {
  DOMAIN_CONSTANTS,
  IN_FLIGHT_JOB_STATES,
  JOB_NAMES,
  QUEUE_NAMES,
} from '../common/constants';

export type PollTriggerReason = 'created' | 'manual' | 'scheduled';

export interface PollCompetitorJobData {
  readonly competitorId: string;
  readonly reason: PollTriggerReason;
  readonly rateLimitDelays?: number;
}

@Injectable()
export class PollQueueService {
  constructor(
    @InjectQueue(QUEUE_NAMES.POLL_COMPETITOR)
    private readonly queue: Queue<PollCompetitorJobData>,
  ) {}

  async enqueuePoll(competitorId: string, reason: PollTriggerReason): Promise<void> {
    const isScheduled = reason === 'scheduled';
    const jobId = isScheduled
      ? `poll_sched_${competitorId}`
      : `poll_${reason}_${competitorId}_${randomUUID()}`;

    if (isScheduled) {
      const existing = await this.queue.getJob(jobId);
      if (existing) {
        const state = await existing.getState();
        if (IN_FLIGHT_JOB_STATES.has(state)) {
          return;
        }
        await existing.remove().catch(() => undefined);
      }
    }

    await this.queue.add(
      JOB_NAMES.POLL,
      { competitorId, reason, rateLimitDelays: 0 },
      {
        jobId,
        priority: isScheduled
          ? DOMAIN_CONSTANTS.POLL_PRIORITY_SCHEDULED
          : DOMAIN_CONSTANTS.POLL_PRIORITY_IMMEDIATE,
        attempts: 1,
        removeOnComplete: DOMAIN_CONSTANTS.QUEUE_REMOVE_ON_COMPLETE,
        removeOnFail: DOMAIN_CONSTANTS.QUEUE_REMOVE_ON_FAIL,
      },
    );
  }
}
