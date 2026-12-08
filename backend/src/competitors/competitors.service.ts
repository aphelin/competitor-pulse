import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { DOMAIN_CONSTANTS, SUMMARY_REASONS, TIME_MS } from '../common/constants';
import { extractErrorMessage } from '../common/error-utils';
import { AppConfigService } from '../config/app-config.service';
import { CompetitorRepository } from '../database/repositories/competitor.repository';
import { SnapshotRepository } from '../database/repositories/snapshot.repository';
import { PollQueueService } from '../polling/poll-queue.service';
import { SummarizationQueueService } from '../summarization/summarization-queue.service';
import {
  CompetitorResponseDto,
  mapCompetitorDto,
  mapSnapshotDto,
  SnapshotResponseDto,
} from './competitors.dto';

@Injectable()
export class CompetitorsService {
  constructor(
    private readonly competitorRepo: CompetitorRepository,
    private readonly snapshotRepo: SnapshotRepository,
    private readonly pollQueue: PollQueueService,
    private readonly summarizationQueue: SummarizationQueueService,
    private readonly config: AppConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CompetitorsService.name);
  }

  private getRecentChangeCutoff(): Date {
    return new Date(Date.now() - DOMAIN_CONSTANTS.RECENT_CHANGE_WINDOW_HOURS * TIME_MS.HOUR);
  }

  async listCompetitors(): Promise<CompetitorResponseDto[]> {
    const active = await this.competitorRepo.findAllActiveWithRecentChanges(
      this.getRecentChangeCutoff(),
    );
    return active.map(mapCompetitorDto);
  }

  async trackCompetitor(id: string): Promise<CompetitorResponseDto> {
    const initialNextPollAt = new Date(Date.now() + this.config.pollClaimLeaseMs);

    const result = await this.competitorRepo.createOrRestore(id, initialNextPollAt);
    if (result.status === 'ALREADY_EXISTS') {
      throw new ConflictException(`Competitor "${id}" is already tracked.`);
    }

    try {
      await this.pollQueue.enqueuePoll(id, 'created');
    } catch (error: unknown) {
      this.logger.warn(
        { competitorId: id, err: extractErrorMessage(error, 'Unknown queue error') },
        'Immediate poll enqueue failed on create; releasing claim for scheduler',
      );
      await this.competitorRepo.releasePollClaim(id).catch(() => undefined);
    }

    const summary = await this.competitorRepo.findActiveSummaryById(
      id,
      this.getRecentChangeCutoff(),
    );
    if (!summary) {
      throw new NotFoundException(`Competitor "${id}" is not tracked.`);
    }
    return mapCompetitorDto(summary);
  }

  async removeCompetitor(id: string): Promise<void> {
    const removed = await this.competitorRepo.softDelete(id);
    if (!removed) {
      throw new NotFoundException(`Competitor "${id}" is not tracked.`);
    }
  }

  async getCompetitorSnapshots(
    competitorId: string,
    limit: number,
    offset: number,
  ): Promise<SnapshotResponseDto[]> {
    const competitor = await this.competitorRepo.findActiveById(competitorId);
    if (!competitor) {
      throw new NotFoundException(`Competitor "${competitorId}" is not tracked.`);
    }

    const snapshots = await this.snapshotRepo.findTimelineByCompetitor(
      competitorId,
      competitor.trackedAt,
      limit,
      offset,
    );
    return snapshots.map(mapSnapshotDto);
  }

  async triggerImmediatePoll(
    competitorId: string,
  ): Promise<{ queued: true; competitorId: string }> {
    const competitor = await this.competitorRepo.findActiveById(competitorId);
    if (!competitor) {
      throw new NotFoundException(`Competitor "${competitorId}" is not tracked.`);
    }

    await this.pollQueue.enqueuePoll(competitorId, 'manual');
    return { queued: true, competitorId };
  }

  async retrySnapshotSummary(snapshotId: string): Promise<{ queued: true; snapshotId: string }> {
    const reset = await this.snapshotRepo.resetForSummaryRetry(
      snapshotId,
      SUMMARY_REASONS.PENDING,
    );
    if (!reset) {
      throw new NotFoundException(
        `Snapshot "${snapshotId}" not found or is not eligible for summary retry.`,
      );
    }

    try {
      await this.summarizationQueue.enqueueSnapshot(snapshotId, { manualRetry: true });
    } catch (error: unknown) {
      this.logger.warn(
        { snapshotId, err: extractErrorMessage(error, 'Unknown queue error') },
        'Immediate retry enqueue failed; outbox sweeper will recover it',
      );
    }

    return { queued: true, snapshotId };
  }
}
