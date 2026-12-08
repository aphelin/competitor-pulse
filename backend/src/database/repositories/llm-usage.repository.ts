import { Injectable } from '@nestjs/common';
import { Prisma, SummaryCache } from '@prisma/client';
import { DOMAIN_CONSTANTS } from '../../common/constants';
import { PrismaService } from '../prisma.service';

export interface DailyUsageStatus {
  readonly date: string;
  readonly used: number;
  readonly cap: number;
}

export function getUtcDateKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, DOMAIN_CONSTANTS.ISO_DATE_PREFIX_LENGTH);
}

@Injectable()
export class LlmUsageRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findCachedSummary(
    fromHash: string,
    toHash: string,
    provider: string,
    model: string,
  ): Promise<SummaryCache | null> {
    return this.prisma.summaryCache.findUnique({
      where: {
        fromHash_toHash_provider_model: { fromHash, toHash, provider, model },
      },
    });
  }

  async saveCachedSummary(params: {
    fromHash: string;
    toHash: string;
    summary: string;
    provider: string;
    model: string;
  }): Promise<void> {
    await this.prisma.summaryCache.upsert({
      where: {
        fromHash_toHash_provider_model: {
          fromHash: params.fromHash,
          toHash: params.toHash,
          provider: params.provider,
          model: params.model,
        },
      },
      update: {
        summary: params.summary,
      },
      create: {
        fromHash: params.fromHash,
        toHash: params.toHash,
        summary: params.summary,
        provider: params.provider,
        model: params.model,
      },
    });
  }

  async tryReserveDailySlot(usageDate: string, dailyCap: number): Promise<boolean> {
    if (dailyCap <= 0) {
      return false;
    }

    const rows = await this.prisma.$queryRaw<Array<{ used_count: number }>>(Prisma.sql`
      INSERT INTO daily_llm_usage (usage_date, used_count, daily_cap, updated_at)
      VALUES (${usageDate}, 1, ${dailyCap}, NOW())
      ON CONFLICT (usage_date)
      DO UPDATE SET
        used_count = daily_llm_usage.used_count + 1,
        daily_cap = ${dailyCap},
        updated_at = NOW()
      WHERE daily_llm_usage.used_count < ${dailyCap}
      RETURNING used_count
    `);

    return rows.length > 0;
  }

  async releaseDailySlot(usageDate: string): Promise<void> {
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE daily_llm_usage
      SET used_count = GREATEST(0, used_count - 1), updated_at = NOW()
      WHERE usage_date = ${usageDate}
    `);
  }

  async getDailyUsage(usageDate: string, dailyCap: number): Promise<DailyUsageStatus> {
    const record = await this.prisma.dailyLlmUsage.findUnique({
      where: { usageDate },
    });

    return {
      date: usageDate,
      used: record?.usedCount ?? 0,
      cap: dailyCap,
    };
  }
}
