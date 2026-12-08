import { Injectable } from '@nestjs/common';
import {
  Competitor,
  ListingVersion,
  PollSnapshot,
  PollStatus,
  Prisma,
  SummaryStatus,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { DOMAIN_CONSTANTS } from '../../common/constants';
import { CanonicalListing, PartialListingFields } from '../../domain/listing-normalizer';
import { parseStoredNormalizedPrice } from '../../domain/price-normalizer';
import {
  ChangeType,
  DomainPollStatus,
  DomainSummaryStatus,
} from '../../domain/snapshot-differ';
import { PrismaService } from '../prisma.service';

export type SnapshotWithVersion = PollSnapshot & {
  version: ListingVersion | null;
};

export type SnapshotForSummarization = PollSnapshot & {
  version: ListingVersion | null;
  previousVersion: ListingVersion | null;
};

export interface PendingSnapshotCursor {
  readonly fetchedAt: Date;
  readonly id: string;
}

export interface LockedCompetitorContext {
  readonly competitor: Competitor;
  readonly lastValidListing: CanonicalListing | null;
  readonly recentValidContentHashes: readonly string[];
}

export interface CreatePollSnapshotInput {
  readonly competitorId: string;
  readonly fetchedAt: Date;
  readonly pollStatus: DomainPollStatus;
  readonly versionId: string | null;
  readonly previousVersionId: string | null;
  readonly partialFields: PartialListingFields | null;
  readonly changed: boolean;
  readonly changeTypes: readonly ChangeType[];
  readonly summaryStatus: DomainSummaryStatus;
  readonly summaryReason: string | null;
  readonly errorMessage: string | null;
  readonly httpStatus: number | null;
  readonly latencyMs: number;
}

export interface UpdateCompetitorAfterPollInput {
  readonly competitorId: string;
  readonly lastPolledAt: Date;
  readonly lastPollStatus: DomainPollStatus;
  readonly nextPollAt: Date;
  readonly consecutiveNotFound: number;
  readonly consecutiveUnchanged: number;
  readonly isCurrentlyDelisted: boolean;
  readonly lastValidVersionId?: string;
}

export interface PollTransactionWriter {
  upsertListingVersion(listing: CanonicalListing): Promise<string>;
  createSnapshot(input: CreatePollSnapshotInput): Promise<PollSnapshot>;
  updateCompetitorState(input: UpdateCompetitorAfterPollInput): Promise<void>;
}

const DOMAIN_TO_PRISMA_POLL_STATUS: Readonly<Record<DomainPollStatus, PollStatus>> = {
  OK: PollStatus.OK,
  INCOMPLETE: PollStatus.INCOMPLETE,
  NOT_FOUND: PollStatus.NOT_FOUND,
  ERROR: PollStatus.ERROR,
  TIMEOUT: PollStatus.TIMEOUT,
};

const DOMAIN_TO_PRISMA_SUMMARY_STATUS: Readonly<Record<DomainSummaryStatus, SummaryStatus>> = {
  INITIAL_SNAPSHOT: SummaryStatus.INITIAL_SNAPSHOT,
  NO_CHANGE: SummaryStatus.NO_CHANGE,
  PENDING: SummaryStatus.PENDING,
  READY: SummaryStatus.READY,
  CACHED: SummaryStatus.CACHED,
  FLAPPING_SUPPRESSED: SummaryStatus.FLAPPING_SUPPRESSED,
  CAP_REACHED: SummaryStatus.CAP_REACHED,
  FAILED: SummaryStatus.FAILED,
  INVALID_OUTPUT: SummaryStatus.INVALID_OUTPUT,
  POLL_FAILED: SummaryStatus.POLL_FAILED,
  INCOMPLETE_LISTING: SummaryStatus.INCOMPLETE_LISTING,
  DELISTED: SummaryStatus.DELISTED,
  RELISTED_UNCHANGED: SummaryStatus.RELISTED_UNCHANGED,
  NOT_FOUND: SummaryStatus.NOT_FOUND,
};

const RETRIABLE_SUMMARY_STATUSES: SummaryStatus[] = [
  SummaryStatus.FAILED,
  SummaryStatus.INVALID_OUTPUT,
  SummaryStatus.CAP_REACHED,
];

function toCanonicalListing(version: ListingVersion | null): CanonicalListing | null {
  if (!version) {
    return null;
  }
  return {
    title: version.title,
    tagline: version.tagline,
    priceDisplay: version.priceDisplay,
    priceCanonical: parseStoredNormalizedPrice(version.priceCanonical, version.priceDisplay),
    description: version.description,
    contentHash: version.contentHash,
  };
}

function toPartialPayloadJson(
  fields: PartialListingFields | null,
): Prisma.InputJsonObject | typeof Prisma.JsonNull {
  if (!fields) {
    return Prisma.JsonNull;
  }
  return {
    title: fields.title,
    tagline: fields.tagline,
    price: fields.price,
    description: fields.description,
  };
}

@Injectable()
export class SnapshotRepository {
  constructor(private readonly prisma: PrismaService) {}

  private createTransactionWriter(tx: Prisma.TransactionClient): PollTransactionWriter {
    return {
      async upsertListingVersion(listing: CanonicalListing): Promise<string> {
        const id = randomUUID();
        const priceCanonicalJson = JSON.stringify(listing.priceCanonical);
        const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          INSERT INTO listing_versions (id, content_hash, title, tagline, price_display, price_canonical, description)
          VALUES (${id}, ${listing.contentHash}, ${listing.title}, ${listing.tagline}, ${listing.priceDisplay}, ${priceCanonicalJson}::jsonb, ${listing.description})
          ON CONFLICT (content_hash) DO UPDATE
          SET content_hash = EXCLUDED.content_hash
          RETURNING id
        `);
        const persisted = rows[0];
        if (!persisted) {
          throw new Error('Failed to upsert listing_versions row');
        }
        return persisted.id;
      },

      async createSnapshot(input: CreatePollSnapshotInput): Promise<PollSnapshot> {
        return tx.pollSnapshot.create({
          data: {
            competitorId: input.competitorId,
            fetchedAt: input.fetchedAt,
            pollStatus: DOMAIN_TO_PRISMA_POLL_STATUS[input.pollStatus],
            versionId: input.versionId,
            previousVersionId: input.previousVersionId,
            partialPayload: toPartialPayloadJson(input.partialFields),
            changed: input.changed,
            changeTypes: [...input.changeTypes],
            summary: null,
            summaryStatus: DOMAIN_TO_PRISMA_SUMMARY_STATUS[input.summaryStatus],
            summaryReason: input.summaryReason,
            errorMessage: input.errorMessage,
            httpStatus: input.httpStatus,
            latencyMs: input.latencyMs,
          },
        });
      },

      async updateCompetitorState(input: UpdateCompetitorAfterPollInput): Promise<void> {
        await tx.competitor.update({
          where: { id: input.competitorId },
          data: {
            lastPolledAt: input.lastPolledAt,
            lastPollStatus: DOMAIN_TO_PRISMA_POLL_STATUS[input.lastPollStatus],
            nextPollAt: input.nextPollAt,
            consecutiveNotFound: input.consecutiveNotFound,
            consecutiveUnchanged: input.consecutiveUnchanged,
            isCurrentlyDelisted: input.isCurrentlyDelisted,
            ...(input.lastValidVersionId !== undefined
              ? { lastValidVersionId: input.lastValidVersionId }
              : {}),
          },
        });
      },
    };
  }

  async withLockedCompetitor<T>(
    competitorId: string,
    work: (context: LockedCompetitorContext, writer: PollTransactionWriter) => Promise<T>,
  ): Promise<T | null> {
    return this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id
        FROM competitors
        WHERE id = ${competitorId} AND deleted_at IS NULL
        FOR UPDATE
      `);

      if (lockedRows.length === 0) {
        return null;
      }

      const competitor = await tx.competitor.findUnique({
        where: { id: competitorId },
        include: { lastValidVersion: true },
      });

      if (!competitor || competitor.deletedAt !== null) {
        return null;
      }

      const recentHashRows = await tx.$queryRaw<Array<{ content_hash: string }>>(Prisma.sql`
        WITH recent_polls AS (
          SELECT ps.version_id, ps.poll_status, ROW_NUMBER() OVER () AS seq
          FROM (
            SELECT ps.version_id, ps.poll_status
            FROM poll_snapshots ps
            WHERE ps.competitor_id = ${competitorId}
              AND ps.fetched_at >= GREATEST(
                (SELECT c.tracked_at FROM competitors c WHERE c.id = ${competitorId}),
                (NOW() AT TIME ZONE 'UTC') - (CAST(${DOMAIN_CONSTANTS.FLAPPING_WINDOW_HOURS} AS integer) * INTERVAL '1 hour')
              )
            ORDER BY ps.fetched_at DESC
            LIMIT ${DOMAIN_CONSTANTS.FLAPPING_SCAN_LIMIT}
          ) ps
        )
        SELECT v.content_hash
        FROM recent_polls rp
        INNER JOIN listing_versions v ON v.id = rp.version_id
        WHERE rp.poll_status = 'OK'
          AND rp.version_id IS NOT NULL
        ORDER BY rp.seq ASC
      `);

      const writer = this.createTransactionWriter(tx);
      const context: LockedCompetitorContext = {
        competitor,
        lastValidListing: toCanonicalListing(competitor.lastValidVersion),
        recentValidContentHashes: recentHashRows.map((row) => row.content_hash),
      };

      return work(context, writer);
    });
  }

  async findTimelineByCompetitor(
    competitorId: string,
    trackedSince: Date,
    limit: number,
    offset: number,
  ): Promise<SnapshotWithVersion[]> {
    return this.prisma.pollSnapshot.findMany({
      where: {
        competitorId,
        fetchedAt: { gte: trackedSince },
      },
      orderBy: [{ fetchedAt: 'desc' }, { id: 'desc' }],
      skip: offset,
      take: limit,
      include: { version: true },
    });
  }

  async findActiveForSummarization(snapshotId: string): Promise<SnapshotForSummarization | null> {
    const snapshot = await this.prisma.pollSnapshot.findFirst({
      where: {
        id: snapshotId,
        competitor: { deletedAt: null },
      },
      include: {
        version: true,
        previousVersion: true,
        competitor: { select: { trackedAt: true } },
      },
    });

    if (!snapshot || snapshot.fetchedAt.getTime() < snapshot.competitor.trackedAt.getTime()) {
      return null;
    }

    const { competitor: _competitor, ...result } = snapshot;
    return result;
  }

  async updateSummaryFromPending(
    snapshotId: string,
    data: {
      summary: string | null;
      summaryStatus: SummaryStatus;
      summaryReason: string | null;
      errorMessage?: string | null;
    },
  ): Promise<boolean> {
    const updated = await this.prisma.pollSnapshot.updateMany({
      where: {
        id: snapshotId,
        summaryStatus: SummaryStatus.PENDING,
      },
      data: {
        summary: data.summary,
        summaryStatus: data.summaryStatus,
        summaryReason: data.summaryReason,
        ...(data.errorMessage !== undefined ? { errorMessage: data.errorMessage } : {}),
      },
    });
    return updated.count > 0;
  }

  async findStalePendingSnapshots(
    olderThan: Date,
    limit: number,
    after?: PendingSnapshotCursor,
  ): Promise<PendingSnapshotCursor[]> {
    const cursorClause = after
      ? Prisma.sql`AND (ps.fetched_at > ${after.fetchedAt} OR (ps.fetched_at = ${after.fetchedAt} AND ps.id > ${after.id}))`
      : Prisma.empty;

    return this.prisma.$queryRaw<PendingSnapshotCursor[]>(Prisma.sql`
      SELECT ps.id, ps.fetched_at AS "fetchedAt"
      FROM poll_snapshots ps
      INNER JOIN competitors c ON c.id = ps.competitor_id
      WHERE ps.summary_status = 'PENDING'
        AND ps.fetched_at <= ${olderThan}
        AND c.deleted_at IS NULL
        AND ps.fetched_at >= c.tracked_at
        ${cursorClause}
      ORDER BY ps.fetched_at ASC, ps.id ASC
      LIMIT ${limit}
    `);
  }

  async resetForSummaryRetry(snapshotId: string, pendingReason: string): Promise<boolean> {
    const updatedCount = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE poll_snapshots ps
      SET
        summary = NULL,
        summary_status = 'PENDING'::"SummaryStatus",
        summary_reason = ${pendingReason},
        error_message = NULL
      FROM competitors c
      WHERE ps.id = ${snapshotId}
        AND c.id = ps.competitor_id
        AND c.deleted_at IS NULL
        AND ps.fetched_at >= c.tracked_at
        AND ps.changed = true
        AND ps.version_id IS NOT NULL
        AND ps.previous_version_id IS NOT NULL
        AND ps.summary_status::text IN (${Prisma.join(RETRIABLE_SUMMARY_STATUSES)})
    `);
    return updatedCount > 0;
  }
}
