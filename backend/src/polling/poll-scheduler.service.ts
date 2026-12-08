import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { DOMAIN_CONSTANTS } from '../common/constants';
import { extractErrorMessage } from '../common/error-utils';
import { PeriodicTaskRunner } from '../common/periodic-task-runner';
import { AppConfigService } from '../config/app-config.service';
import { CompetitorRepository } from '../database/repositories/competitor.repository';
import { PollQueueService } from './poll-queue.service';

@Injectable()
export class PollSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly runner: PeriodicTaskRunner;

  constructor(
    private readonly competitorRepo: CompetitorRepository,
    private readonly pollQueue: PollQueueService,
    private readonly config: AppConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PollSchedulerService.name);
    this.runner = new PeriodicTaskRunner(
      this.config.pollSchedulerTickMs,
      async () => {
        await this.dispatchDuePolls();
      },
      (error: unknown) => {
        this.logger.warn({ err: extractErrorMessage(error) }, 'Poll scheduler tick failed');
      },
    );
  }

  onModuleInit(): void {
    if (!this.config.pollSchedulerEnabled) {
      this.logger.info('Poll scheduler disabled via configuration');
      return;
    }
    this.runner.start();
  }

  onModuleDestroy(): void {
    this.runner.stop();
  }

  async dispatchDuePolls(): Promise<number> {
    const dueIds = await this.competitorRepo.claimDueCompetitorIds(
      new Date(),
      this.config.pollClaimLeaseMs,
      DOMAIN_CONSTANTS.POLL_DISPATCH_BATCH_SIZE,
    );

    let dispatched = 0;
    for (const competitorId of dueIds) {
      try {
        await this.pollQueue.enqueuePoll(competitorId, 'scheduled');
        dispatched += 1;
      } catch (error: unknown) {
        this.logger.warn(
          { competitorId, err: extractErrorMessage(error) },
          'Failed to enqueue scheduled poll; releasing claim',
        );
        await this.competitorRepo.releasePollClaim(competitorId).catch(() => undefined);
      }
    }

    if (dispatched > 0) {
      this.logger.debug({ count: dispatched }, 'Dispatched due competitor polls');
    }

    return dispatched;
  }
}
