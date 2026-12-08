import { Injectable } from '@nestjs/common';
import { PollSnapshot } from '@prisma/client';
import { SUMMARY_REASONS } from '../common/constants';
import { AppConfigService } from '../config/app-config.service';
import { SnapshotRepository } from '../database/repositories/snapshot.repository';
import { computeNextPollDelayMs } from '../domain/adaptive-schedule';
import { CanonicalListing, PartialListingFields } from '../domain/listing-normalizer';
import {
  DiffDecision,
  DomainPollStatus,
  DomainSummaryStatus,
  evaluatePollSnapshot,
  PollEvaluationInput,
} from '../domain/snapshot-differ';
import { FetchListingResult } from '../listing-source/listing-source.port';

export const RATE_LIMIT_EXHAUSTED_MESSAGE = 'HTTP 429 rate limit retries exhausted';

export interface IngestPollResult {
  readonly snapshot: PollSnapshot;
  readonly decision: DiffDecision;
}

interface ExtractedFetchMetadata {
  readonly evaluationInput: PollEvaluationInput;
  readonly listing: CanonicalListing | null;
  readonly partialFields: PartialListingFields | null;
  readonly errorMessage: string | null;
  readonly httpStatus: number | null;
  readonly stalePollStatus: DomainPollStatus;
  readonly staleSummaryStatus: DomainSummaryStatus;
}

function extractFetchMetadata(result: FetchListingResult): ExtractedFetchMetadata {
  switch (result.kind) {
    case 'OK':
      return {
        evaluationInput: { kind: 'OK', listing: result.listing },
        listing: result.listing,
        partialFields: null,
        errorMessage: null,
        httpStatus: result.httpStatus,
        stalePollStatus: 'OK',
        staleSummaryStatus: 'NO_CHANGE',
      };
    case 'INCOMPLETE':
      return {
        evaluationInput: {
          kind: 'INCOMPLETE',
          missingFields: result.missingFields,
          partialFields: result.partialFields,
        },
        listing: null,
        partialFields: result.partialFields,
        errorMessage: null,
        httpStatus: result.httpStatus,
        stalePollStatus: 'INCOMPLETE',
        staleSummaryStatus: 'INCOMPLETE_LISTING',
      };
    case 'NOT_FOUND':
      return {
        evaluationInput: { kind: 'NOT_FOUND' },
        listing: null,
        partialFields: null,
        errorMessage: null,
        httpStatus: result.httpStatus,
        stalePollStatus: 'NOT_FOUND',
        staleSummaryStatus: 'NOT_FOUND',
      };
    case 'TIMEOUT':
      return {
        evaluationInput: { kind: 'TIMEOUT', message: result.message },
        listing: null,
        partialFields: null,
        errorMessage: result.message,
        httpStatus: null,
        stalePollStatus: 'TIMEOUT',
        staleSummaryStatus: 'POLL_FAILED',
      };
    case 'ERROR':
      return {
        evaluationInput: { kind: 'ERROR', message: result.message },
        listing: null,
        partialFields: null,
        errorMessage: result.message,
        httpStatus: result.httpStatus,
        stalePollStatus: 'ERROR',
        staleSummaryStatus: 'POLL_FAILED',
      };
    case 'RATE_LIMITED':
      return {
        evaluationInput: { kind: 'ERROR', message: RATE_LIMIT_EXHAUSTED_MESSAGE },
        listing: null,
        partialFields: null,
        errorMessage: RATE_LIMIT_EXHAUSTED_MESSAGE,
        httpStatus: result.httpStatus,
        stalePollStatus: 'ERROR',
        staleSummaryStatus: 'POLL_FAILED',
      };
  }
}

@Injectable()
export class PollIngestionService {
  constructor(
    private readonly snapshotRepo: SnapshotRepository,
    private readonly config: AppConfigService,
  ) {}

  async ingestFetchResult(params: {
    competitorId: string;
    fetchStartedAt: Date;
    fetchedAt: Date;
    fetchResult: FetchListingResult;
  }): Promise<IngestPollResult | null> {
    const { competitorId, fetchStartedAt, fetchedAt, fetchResult } = params;
    const meta = extractFetchMetadata(fetchResult);

    return this.snapshotRepo.withLockedCompetitor(competitorId, async (context, writer) => {
      const { competitor, lastValidListing, recentValidContentHashes } = context;

      // Guard against out-of-order concurrent poll completion:
      // omit versionId so recentValidContentHashes is never poisoned, and anchor fetchedAt <= lastPolledAt
      const isStaleResponse =
        competitor.lastPolledAt !== null &&
        competitor.lastPolledAt.getTime() > fetchStartedAt.getTime();

      if (isStaleResponse) {
        const staleSummaryStatus: DomainSummaryStatus =
          meta.stalePollStatus === 'NOT_FOUND' && lastValidListing !== null
            ? 'DELISTED'
            : meta.staleSummaryStatus;

        const staleDecision: DiffDecision = {
          pollStatus: meta.stalePollStatus,
          changed: false,
          changeTypes: [],
          summaryStatus: staleSummaryStatus,
          summaryReason: SUMMARY_REASONS.STALE_POLL,
          shouldUpdateLastValidVersion: false,
          shouldEnqueueSummary: false,
          nextIsCurrentlyDelisted: competitor.isCurrentlyDelisted,
        };

        const stalePartialFields: PartialListingFields | null =
          meta.listing !== null
            ? {
                title: meta.listing.title,
                tagline: meta.listing.tagline,
                price: meta.listing.priceDisplay,
                description: meta.listing.description,
              }
            : meta.partialFields;

        const snapshot = await writer.createSnapshot({
          competitorId,
          fetchedAt: fetchStartedAt,
          pollStatus: staleDecision.pollStatus,
          versionId: null,
          previousVersionId: null,
          partialFields: stalePartialFields,
          changed: false,
          changeTypes: [],
          summaryStatus: staleDecision.summaryStatus,
          summaryReason: staleDecision.summaryReason,
          errorMessage: meta.errorMessage,
          httpStatus: meta.httpStatus,
          latencyMs: fetchResult.latencyMs,
        });

        return { snapshot, decision: staleDecision };
      }

      const versionId = meta.listing ? await writer.upsertListingVersion(meta.listing) : null;

      const decision = evaluatePollSnapshot(
        {
          previousValid: lastValidListing,
          recentValidHashes: recentValidContentHashes,
          wasDelisted: competitor.isCurrentlyDelisted,
        },
        meta.evaluationInput,
      );

      const nextConsecutiveNotFound =
        decision.pollStatus === 'NOT_FOUND' ? competitor.consecutiveNotFound + 1 : 0;

      const nextConsecutiveUnchanged =
        decision.pollStatus === 'OK'
          ? decision.changed
            ? 0
            : competitor.consecutiveUnchanged + 1
          : competitor.consecutiveUnchanged;

      const nextDelayMs = computeNextPollDelayMs({
        baseIntervalMs: this.config.pollIntervalMs,
        adaptiveBackoffEnabled: this.config.adaptiveBackoffEnabled,
        adaptiveMaxIntervalMs: this.config.adaptiveMaxIntervalMs,
        notFoundMaxBackoffMs: this.config.notFoundMaxBackoffMs,
        pollStatus: decision.pollStatus,
        consecutiveNotFound: nextConsecutiveNotFound,
        consecutiveUnchanged: nextConsecutiveUnchanged,
      });

      const snapshot = await writer.createSnapshot({
        competitorId,
        fetchedAt,
        pollStatus: decision.pollStatus,
        versionId,
        previousVersionId: decision.shouldEnqueueSummary
          ? competitor.lastValidVersionId
          : null,
        partialFields: meta.partialFields,
        changed: decision.changed,
        changeTypes: decision.changeTypes,
        summaryStatus: decision.summaryStatus,
        summaryReason: decision.summaryReason,
        errorMessage: meta.errorMessage,
        httpStatus: meta.httpStatus,
        latencyMs: fetchResult.latencyMs,
      });

      await writer.updateCompetitorState({
        competitorId,
        lastPolledAt: fetchedAt,
        lastPollStatus: decision.pollStatus,
        nextPollAt: new Date(fetchedAt.getTime() + nextDelayMs),
        consecutiveNotFound: nextConsecutiveNotFound,
        consecutiveUnchanged: nextConsecutiveUnchanged,
        isCurrentlyDelisted: decision.nextIsCurrentlyDelisted,
        ...(decision.shouldUpdateLastValidVersion && versionId
          ? { lastValidVersionId: versionId }
          : {}),
      });

      return { snapshot, decision };
    });
  }
}
