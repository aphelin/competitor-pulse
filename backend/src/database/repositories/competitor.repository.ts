import { Injectable } from '@nestjs/common';
import { Competitor, ListingVersion, PollSnapshot, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';

export interface ActiveCompetitorSummary {
  readonly competitor: Competitor & { lastValidVersion: ListingVersion | null };
  readonly latestRecentChange: Pick<PollSnapshot, 'fetchedAt'> | null;
}

export type CreateCompetitorResult =
  | { readonly status: 'CREATED'; readonly competitorId: string }
  | { readonly status: 'ALREADY_EXISTS' };

type CompetitorWithSummaryRelations = Competitor & {
  lastValidVersion: ListingVersion | null;
  snapshots: Array<Pick<PollSnapshot, 'fetchedAt'>>;
};

@Injectable()
export class CompetitorRepository {
  constructor(private readonly prisma: PrismaService) {}

  private buildSummaryInclude(since: Date) {
    return {
      lastValidVersion: true,
      snapshots: {
        where: {
          changed: true,
          fetchedAt: { gte: since },
        },
        orderBy: { fetchedAt: 'desc' as const },
        take: 1,
        select: { fetchedAt: true },
      },
    };
  }

  private toActiveCompetitorSummary(
    row: CompetitorWithSummaryRelations,
  ): ActiveCompetitorSummary {
    const candidate = row.snapshots[0] ?? null;
    const latestRecentChange =
      candidate !== null && candidate.fetchedAt.getTime() >= row.trackedAt.getTime()
        ? candidate
        : null;
    return {
      competitor: row,
      latestRecentChange,
    };
  }

  async findActiveById(
    id: string,
  ): Promise<(Competitor & { lastValidVersion: ListingVersion | null }) | null> {
    return this.prisma.competitor.findFirst({
      where: { id, deletedAt: null },
      include: { lastValidVersion: true },
    });
  }

  async findActiveSummaryById(
    id: string,
    since: Date,
  ): Promise<ActiveCompetitorSummary | null> {
    const row = await this.prisma.competitor.findFirst({
      where: { id, deletedAt: null },
      include: this.buildSummaryInclude(since),
    });

    return row ? this.toActiveCompetitorSummary(row) : null;
  }

  async findAllActiveWithRecentChanges(since: Date): Promise<ActiveCompetitorSummary[]> {
    const rows = await this.prisma.competitor.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: 'asc' },
      include: this.buildSummaryInclude(since),
    });

    return rows.map((row) => this.toActiveCompetitorSummary(row));
  }

  async createOrRestore(id: string, initialNextPollAt: Date): Promise<CreateCompetitorResult> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      INSERT INTO competitors (id, tracked_at, next_poll_at)
      VALUES (${id}, NOW() AT TIME ZONE 'UTC', ${initialNextPollAt})
      ON CONFLICT (id) DO UPDATE
      SET
        deleted_at = NULL,
        tracked_at = NOW() AT TIME ZONE 'UTC',
        next_poll_at = ${initialNextPollAt},
        last_valid_version_id = NULL,
        last_polled_at = NULL,
        last_poll_status = NULL,
        is_currently_delisted = false,
        consecutive_not_found = 0,
        consecutive_unchanged = 0
      WHERE competitors.deleted_at IS NOT NULL
      RETURNING id
    `);

    const createdRow = rows[0];
    if (!createdRow) {
      return { status: 'ALREADY_EXISTS' };
    }

    return { status: 'CREATED', competitorId: createdRow.id };
  }

  async releasePollClaim(id: string): Promise<void> {
    await this.prisma.competitor.updateMany({
      where: { id, deletedAt: null },
      data: { nextPollAt: new Date() },
    });
  }

  async softDelete(id: string): Promise<boolean> {
    const result = await this.prisma.competitor.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    return result.count > 0;
  }

  async claimDueCompetitorIds(now: Date, leaseMs: number, limit: number): Promise<string[]> {
    const leasedUntil = new Date(now.getTime() + leaseMs);
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      UPDATE competitors
      SET next_poll_at = ${leasedUntil}
      WHERE id IN (
        SELECT id
        FROM competitors
        WHERE deleted_at IS NULL
          AND next_poll_at <= ${now}
        ORDER BY next_poll_at ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id
    `);

    return rows.map((row) => row.id);
  }
}
