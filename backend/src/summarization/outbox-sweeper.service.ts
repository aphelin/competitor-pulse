import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { DOMAIN_CONSTANTS } from '../common/constants';
import { extractErrorMessage } from '../common/error-utils';
import { PeriodicTaskRunner } from '../common/periodic-task-runner';
import { AppConfigService } from '../config/app-config.service';
import {
  PendingSnapshotCursor,
  SnapshotRepository,
} from '../database/repositories/snapshot.repository';
import { SummarizationQueueService } from './summarization-queue.service';

@Injectable()
export class OutboxSweeperService implements OnModuleInit, OnModuleDestroy {
  private readonly runner: PeriodicTaskRunner;
  private lastCursor: PendingSnapshotCursor | undefined;

  constructor(
    private readonly snapshotRepo: SnapshotRepository,
    private readonly queueService: SummarizationQueueService,
    private readonly config: AppConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OutboxSweeperService.name);
    this.runner = new PeriodicTaskRunner(
      this.config.outboxSweepIntervalMs,
      async () => {
        await this.sweepStalePendingSnapshots();
      },
      (error: unknown) => {
        this.logger.warn({ err: extractErrorMessage(error) }, 'Outbox sweep failed');
      },
    );
  }

  onModuleInit(): void {
    if (this.config.isTest) {
      return;
    }
    this.runner.start();
  }

  onModuleDestroy(): void {
    this.runner.stop();
  }

  async sweepStalePendingSnapshots(): Promise<number> {
    const olderThan = new Date(Date.now() - this.config.outboxStaleThresholdMs);
    const staleRows = await this.snapshotRepo.findStalePendingSnapshots(
      olderThan,
      DOMAIN_CONSTANTS.OUTBOX_SWEEP_BATCH_SIZE,
      this.lastCursor,
    );

    if (staleRows.length < DOMAIN_CONSTANTS.OUTBOX_SWEEP_BATCH_SIZE) {
      this.lastCursor = undefined;
    } else {
      this.lastCursor = staleRows[staleRows.length - 1];
    }

    let recovered = 0;
    for (const row of staleRows) {
      try {
        await this.queueService.enqueueSnapshot(row.id);
        recovered += 1;
      } catch (error: unknown) {
        this.logger.warn(
          { snapshotId: row.id, err: extractErrorMessage(error) },
          'Failed to re-enqueue stale pending snapshot',
        );
      }
    }

    if (recovered > 0) {
      this.logger.info(
        { count: recovered },
        'Outbox sweeper checked stale pending summary snapshots',
      );
    }

    return recovered;
  }
}
