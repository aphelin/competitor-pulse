import { PollStatus, SummaryStatus } from '@prisma/client';
import { z } from 'zod';
import { DOMAIN_CONSTANTS } from '../common/constants';
import { ActiveCompetitorSummary } from '../database/repositories/competitor.repository';
import { SnapshotWithVersion } from '../database/repositories/snapshot.repository';
import { PartialListingFields } from '../domain/listing-normalizer';

export const competitorIdSchema = z
  .string({ required_error: 'Competitor id is required' })
  .trim()
  .min(DOMAIN_CONSTANTS.COMPETITOR_ID_MIN_LENGTH, 'Competitor id cannot be empty')
  .max(
    DOMAIN_CONSTANTS.COMPETITOR_ID_MAX_LENGTH,
    `Competitor id must be at most ${DOMAIN_CONSTANTS.COMPETITOR_ID_MAX_LENGTH} characters`,
  )
  .regex(
    DOMAIN_CONSTANTS.COMPETITOR_ID_PATTERN,
    'Competitor id must start with an alphanumeric character and contain only letters, digits, dots, hyphens, or underscores',
  );

export const snapshotIdSchema = z.string().uuid('Snapshot id must be a valid UUID');

export const createCompetitorSchema = z.object({
  id: competitorIdSchema,
});

export const paginationQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(DOMAIN_CONSTANTS.MAX_SNAPSHOT_LIMIT)
    .default(DOMAIN_CONSTANTS.DEFAULT_SNAPSHOT_LIMIT),
  offset: z.coerce.number().int().min(0).default(0),
});

export interface CompetitorResponseDto {
  readonly id: string;
  readonly createdAt: string;
  readonly lastPolledAt: string | null;
  readonly lastPollStatus: PollStatus | null;
  readonly changedInLast24h: boolean;
  readonly lastChangedAt: string | null;
  readonly latestTitle: string | null;
  readonly latestPrice: string | null;
  readonly isCurrentlyDelisted: boolean;
}

export interface SnapshotResponseDto {
  readonly id: string;
  readonly fetchedAt: string;
  readonly pollStatus: PollStatus;
  readonly title: string | null;
  readonly tagline: string | null;
  readonly price: string | null;
  readonly description: string | null;
  readonly changed: boolean;
  readonly changeTypes: readonly string[];
  readonly summary: string | null;
  readonly summaryStatus: SummaryStatus;
  readonly summaryReason: string | null;
  readonly errorMessage: string | null;
  readonly httpStatus: number | null;
  readonly latencyMs: number | null;
}

function readNullableString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' ? value : null;
}

function parsePartialPayload(raw: unknown): PartialListingFields | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  return {
    title: readNullableString(record, 'title'),
    tagline: readNullableString(record, 'tagline'),
    price: readNullableString(record, 'price'),
    description: readNullableString(record, 'description'),
  };
}

export function mapCompetitorDto(entry: ActiveCompetitorSummary): CompetitorResponseDto {
  const { competitor, latestRecentChange } = entry;
  return {
    id: competitor.id,
    createdAt: competitor.createdAt.toISOString(),
    lastPolledAt: competitor.lastPolledAt ? competitor.lastPolledAt.toISOString() : null,
    lastPollStatus: competitor.lastPollStatus,
    changedInLast24h: latestRecentChange !== null,
    lastChangedAt: latestRecentChange ? latestRecentChange.fetchedAt.toISOString() : null,
    latestTitle: competitor.lastValidVersion?.title ?? null,
    latestPrice: competitor.lastValidVersion?.priceDisplay ?? null,
    isCurrentlyDelisted: competitor.isCurrentlyDelisted,
  };
}

export function mapSnapshotDto(snapshot: SnapshotWithVersion): SnapshotResponseDto {
  const partial = parsePartialPayload(snapshot.partialPayload);

  return {
    id: snapshot.id,
    fetchedAt: snapshot.fetchedAt.toISOString(),
    pollStatus: snapshot.pollStatus,
    title: snapshot.version?.title ?? partial?.title ?? null,
    tagline: snapshot.version?.tagline ?? partial?.tagline ?? null,
    price: snapshot.version?.priceDisplay ?? partial?.price ?? null,
    description: snapshot.version?.description ?? partial?.description ?? null,
    changed: snapshot.changed,
    changeTypes: snapshot.changeTypes,
    summary: snapshot.summary,
    summaryStatus: snapshot.summaryStatus,
    summaryReason: snapshot.summaryReason,
    errorMessage: snapshot.errorMessage,
    httpStatus: snapshot.httpStatus,
    latencyMs: snapshot.latencyMs,
  };
}
