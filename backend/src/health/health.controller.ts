import { Controller, Get, Inject } from '@nestjs/common';
import { DI_TOKENS } from '../common/constants';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../database/prisma.service';
import {
  DailyUsageStatus,
  getUtcDateKey,
  LlmUsageRepository,
} from '../database/repositories/llm-usage.repository';
import { CircuitState, LlmGateway } from '../llm/llm-gateway.interface';
import { RedisInfraPort } from '../rate-limit/redis-infra.service';

export interface HealthResponseDto {
  readonly ok: boolean;
  readonly db: boolean;
  readonly redis: boolean;
  readonly pollIntervalSeconds: number;
  readonly rateLimitRps: number;
  readonly llmProvider: string;
  readonly llmModel: string;
  readonly llmCircuitState: CircuitState;
  readonly llmUsage: DailyUsageStatus;
}

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(DI_TOKENS.REDIS_INFRA) private readonly redisInfra: RedisInfraPort,
    private readonly llmUsageRepo: LlmUsageRepository,
    @Inject(DI_TOKENS.LLM_GATEWAY) private readonly llmGateway: LlmGateway,
    private readonly config: AppConfigService,
  ) {}

  @Get()
  async getHealth(): Promise<HealthResponseDto> {
    const [db, redis] = await Promise.all([
      this.prisma.checkConnection(),
      this.redisInfra.checkConnection(),
    ]);

    const fallbackUsage: DailyUsageStatus = {
      date: getUtcDateKey(),
      used: 0,
      cap: this.config.llmDailyCap,
    };

    const llmUsage = db
      ? await this.llmUsageRepo
          .getDailyUsage(fallbackUsage.date, this.config.llmDailyCap)
          .catch(() => fallbackUsage)
      : fallbackUsage;

    return {
      ok: db && redis,
      db,
      redis,
      pollIntervalSeconds: this.config.pollIntervalSeconds,
      rateLimitRps: this.config.rateLimitRps,
      llmProvider: this.llmGateway.providerName,
      llmModel: this.llmGateway.modelName,
      llmCircuitState: this.llmGateway.getState(),
      llmUsage,
    };
  }
}
