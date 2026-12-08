import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { CompetitorRepository } from './repositories/competitor.repository';
import { LlmUsageRepository } from './repositories/llm-usage.repository';
import { SnapshotRepository } from './repositories/snapshot.repository';

@Global()
@Module({
  providers: [
    PrismaService,
    CompetitorRepository,
    SnapshotRepository,
    LlmUsageRepository,
  ],
  exports: [
    PrismaService,
    CompetitorRepository,
    SnapshotRepository,
    LlmUsageRepository,
  ],
})
export class DatabaseModule {}
