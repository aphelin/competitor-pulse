import { Inject, Injectable } from '@nestjs/common';
import { ListingVersion, SummaryStatus } from '@prisma/client';
import { PinoLogger } from 'nestjs-pino';
import {
  DI_TOKENS,
  DOMAIN_CONSTANTS,
  REDIS_KEYS,
  SUMMARY_REASONS,
} from '../common/constants';
import { extractErrorMessage } from '../common/error-utils';
import { AppConfigService } from '../config/app-config.service';
import {
  getUtcDateKey,
  LlmUsageRepository,
} from '../database/repositories/llm-usage.repository';
import {
  SnapshotForSummarization,
  SnapshotRepository,
} from '../database/repositories/snapshot.repository';
import { validateLlmSummaryOutput } from '../domain/llm-output.validator';
import {
  buildChangeSummaryPrompt,
  ListingSnapshotView,
} from '../domain/llm-prompt.builder';
import { parseStoredNormalizedPrice } from '../domain/price-normalizer';
import { ChangeType, isChangeType } from '../domain/snapshot-differ';
import { LlmGateway } from '../llm/llm-gateway.interface';
import { LlmGenerationResult, LlmProviderError } from '../llm/llm-provider.interface';
import { LlmTraceOutcome, LlmTracer } from '../llm/tracing/llm-tracer.interface';
import { RedisInfraPort } from '../rate-limit/redis-infra.service';

export type SummarizeSnapshotResult =
  | { readonly status: 'COMPLETED' }
  | { readonly status: 'DEFER_CIRCUIT_OPEN' };

interface TraceRecordInput {
  readonly snapshotId: string;
  readonly competitorId: string;
  readonly outcome: LlmTraceOutcome;
  readonly cacheHit: boolean;
  readonly latencyMs: number;
  readonly provider?: string;
  readonly model?: string;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly errorMessage?: string;
  readonly promptPreview?: string;
  readonly outputPreview?: string;
}

function parseChangeTypes(raw: readonly string[]): ChangeType[] {
  return raw.filter(isChangeType);
}

function toListingSnapshotView(version: ListingVersion): ListingSnapshotView {
  const parsedPrice = parseStoredNormalizedPrice(version.priceCanonical, version.priceDisplay);
  return {
    title: version.title,
    tagline: version.tagline,
    priceDisplay: version.priceDisplay,
    priceIsStructured: parsedPrice.rawNormalized === undefined,
    description: version.description,
  };
}

@Injectable()
export class SnapshotSummarizationService {
  constructor(
    private readonly snapshotRepo: SnapshotRepository,
    private readonly llmUsageRepo: LlmUsageRepository,
    @Inject(DI_TOKENS.LLM_GATEWAY) private readonly llmGateway: LlmGateway,
    @Inject(DI_TOKENS.LLM_TRACER) private readonly tracer: LlmTracer,
    @Inject(DI_TOKENS.REDIS_INFRA) private readonly redisInfra: RedisInfraPort,
    private readonly config: AppConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(SnapshotSummarizationService.name);
  }

  private async recordTrace(input: TraceRecordInput): Promise<void> {
    await this.tracer.recordGeneration({
      snapshotId: input.snapshotId,
      competitorId: input.competitorId,
      provider: input.provider ?? this.llmGateway.providerName,
      model: input.model ?? this.llmGateway.modelName,
      outcome: input.outcome,
      cacheHit: input.cacheHit,
      circuitState: this.llmGateway.getState(),
      latencyMs: input.latencyMs,
      promptTokens: input.promptTokens,
      completionTokens: input.completionTokens,
      errorMessage: input.errorMessage,
      promptPreview: input.promptPreview,
      outputPreview: input.outputPreview,
    });
  }

  private async persistAndTraceOutcome(
    params: TraceRecordInput & {
      summary: string | null;
      summaryStatus: SummaryStatus;
      summaryReason: string | null;
    },
  ): Promise<boolean> {
    const updated = await this.snapshotRepo.updateSummaryFromPending(params.snapshotId, {
      summary: params.summary,
      summaryStatus: params.summaryStatus,
      summaryReason: params.summaryReason,
      errorMessage: params.errorMessage ?? null,
    });

    if (updated) {
      await this.recordTrace(params);
    }

    return updated;
  }

  private async tryServeFromCache(
    snapshot: SnapshotForSummarization,
    fromHash: string,
    toHash: string,
  ): Promise<boolean> {
    const cached = await this.llmUsageRepo.findCachedSummary(
      fromHash,
      toHash,
      this.llmGateway.providerName,
      this.llmGateway.modelName,
    );
    if (!cached) {
      return false;
    }

    await this.persistAndTraceOutcome({
      snapshotId: snapshot.id,
      competitorId: snapshot.competitorId,
      summary: cached.summary,
      summaryStatus: SummaryStatus.CACHED,
      summaryReason: SUMMARY_REASONS.CACHED,
      outcome: 'CACHED',
      provider: cached.provider,
      model: cached.model,
      cacheHit: true,
      latencyMs: 0,
      outputPreview: cached.summary,
    });
    return true;
  }

  private async handleCircuitOpen(params: {
    snapshot: SnapshotForSummarization;
    circuitOpenDelays: number;
    latencyMs: number;
    errorMessage: string;
    promptPreview?: string;
  }): Promise<SummarizeSnapshotResult> {
    const { snapshot, circuitOpenDelays, latencyMs, errorMessage, promptPreview } = params;

    if (circuitOpenDelays < DOMAIN_CONSTANTS.LLM_CB_MAX_DEFER_ATTEMPTS) {
      await this.persistAndTraceOutcome({
        snapshotId: snapshot.id,
        competitorId: snapshot.competitorId,
        summary: null,
        summaryStatus: SummaryStatus.PENDING,
        summaryReason: SUMMARY_REASONS.CIRCUIT_OPEN_DEFERRED,
        outcome: 'CIRCUIT_OPEN',
        cacheHit: false,
        latencyMs,
        promptPreview,
      });
      return { status: 'DEFER_CIRCUIT_OPEN' };
    }

    await this.persistAndTraceOutcome({
      snapshotId: snapshot.id,
      competitorId: snapshot.competitorId,
      summary: null,
      summaryStatus: SummaryStatus.FAILED,
      summaryReason: SUMMARY_REASONS.CIRCUIT_OPEN,
      errorMessage,
      outcome: 'CIRCUIT_OPEN',
      cacheHit: false,
      latencyMs,
      promptPreview,
    });
    return { status: 'COMPLETED' };
  }

  private async handleProviderError(params: {
    error: unknown;
    snapshot: SnapshotForSummarization;
    usageDate: string;
    latencyMs: number;
    promptPreview: string;
    isFinalAttempt: boolean;
    circuitOpenDelays: number;
  }): Promise<SummarizeSnapshotResult> {
    const {
      error,
      snapshot,
      usageDate,
      latencyMs,
      promptPreview,
      isFinalAttempt,
      circuitOpenDelays,
    } = params;
    const errorMessage = extractErrorMessage(error, 'Unknown LLM failure');

    if (this.llmGateway.isShutdownError(error)) {
      await this.llmUsageRepo.releaseDailySlot(usageDate).catch(() => undefined);
      throw error;
    }

    if (this.llmGateway.isCircuitOpenError(error)) {
      await this.llmUsageRepo.releaseDailySlot(usageDate).catch(() => undefined);
      if (this.llmGateway.getState() === 'OPEN') {
        return this.handleCircuitOpen({
          snapshot,
          circuitOpenDelays,
          latencyMs,
          errorMessage,
          promptPreview,
        });
      }
      // Re-throw whenever the circuit is HALF_OPEN or has already transitioned to CLOSED
      // (avoiding a TOCTOU false failure when a winning HALF_OPEN probe completes during releaseDailySlot)
      if (!isFinalAttempt) {
        throw error;
      }
      await this.persistAndTraceOutcome({
        snapshotId: snapshot.id,
        competitorId: snapshot.competitorId,
        summary: null,
        summaryStatus: SummaryStatus.FAILED,
        summaryReason: SUMMARY_REASONS.CIRCUIT_OPEN,
        errorMessage,
        outcome: 'CIRCUIT_OPEN',
        cacheHit: false,
        latencyMs,
        promptPreview,
      });
      return { status: 'COMPLETED' };
    }

    const isNonTransient = error instanceof LlmProviderError && !error.transient;

    if (isNonTransient || isFinalAttempt) {
      await this.persistAndTraceOutcome({
        snapshotId: snapshot.id,
        competitorId: snapshot.competitorId,
        summary: null,
        summaryStatus: SummaryStatus.FAILED,
        summaryReason: SUMMARY_REASONS.FAILED,
        errorMessage,
        outcome: 'FAILED',
        cacheHit: false,
        latencyMs,
        promptPreview,
      });
      return { status: 'COMPLETED' };
    }

    await this.recordTrace({
      snapshotId: snapshot.id,
      competitorId: snapshot.competitorId,
      outcome: 'FAILED',
      cacheHit: false,
      latencyMs,
      errorMessage,
      promptPreview,
    });

    throw error;
  }

  private async runLockedSummarization(
    snapshotId: string,
    isFinalAttempt: boolean,
    circuitOpenDelays: number,
  ): Promise<SummarizeSnapshotResult> {
    const snapshot = await this.snapshotRepo.findActiveForSummarization(snapshotId);

    if (
      !snapshot ||
      snapshot.summaryStatus !== SummaryStatus.PENDING ||
      !snapshot.version ||
      !snapshot.previousVersion
    ) {
      return { status: 'COMPLETED' };
    }

    const fromHash = snapshot.previousVersion.contentHash;
    const toHash = snapshot.version.contentHash;

    if (await this.tryServeFromCache(snapshot, fromHash, toHash)) {
      return { status: 'COMPLETED' };
    }

    if (this.llmGateway.getState() === 'OPEN') {
      return this.handleCircuitOpen({
        snapshot,
        circuitOpenDelays,
        latencyMs: 0,
        errorMessage: 'LLM circuit breaker is open',
      });
    }

    const usageDate = getUtcDateKey();
    const reserved = await this.llmUsageRepo.tryReserveDailySlot(
      usageDate,
      this.config.llmDailyCap,
    );

    if (!reserved) {
      await this.persistAndTraceOutcome({
        snapshotId,
        competitorId: snapshot.competitorId,
        summary: null,
        summaryStatus: SummaryStatus.CAP_REACHED,
        summaryReason: SUMMARY_REASONS.CAP_REACHED,
        outcome: 'CAP_REACHED',
        cacheHit: false,
        latencyMs: 0,
      });
      return { status: 'COMPLETED' };
    }

    const prompt = buildChangeSummaryPrompt({
      competitorId: snapshot.competitorId,
      changeTypes: parseChangeTypes(snapshot.changeTypes),
      previous: toListingSnapshotView(snapshot.previousVersion),
      current: toListingSnapshotView(snapshot.version),
    });

    const promptPreview = prompt.user.slice(0, DOMAIN_CONSTANTS.PROMPT_PREVIEW_MAX_CHARS);
    const startedAt = Date.now();

    let generation: LlmGenerationResult;
    try {
      generation = await this.llmGateway.generateSummary(prompt);
    } catch (error: unknown) {
      return this.handleProviderError({
        error,
        snapshot,
        usageDate,
        latencyMs: Math.max(0, Date.now() - startedAt),
        promptPreview,
        isFinalAttempt,
        circuitOpenDelays,
      });
    }

    // Output validation and DB persistence run strictly outside the LLM error catch block
    const validation = validateLlmSummaryOutput(generation.content);

    if (!validation.valid) {
      await this.persistAndTraceOutcome({
        snapshotId,
        competitorId: snapshot.competitorId,
        summary: null,
        summaryStatus: SummaryStatus.INVALID_OUTPUT,
        summaryReason: SUMMARY_REASONS.INVALID_OUTPUT,
        errorMessage: validation.reason,
        outcome: 'INVALID_OUTPUT',
        provider: generation.provider,
        model: generation.model,
        cacheHit: false,
        latencyMs: generation.latencyMs,
        promptTokens: generation.promptTokens,
        completionTokens: generation.completionTokens,
        promptPreview,
      });
      return { status: 'COMPLETED' };
    }

    // Best-effort cache write keyed by configured gateway provider+model so lookup and write stay symmetric
    await this.llmUsageRepo
      .saveCachedSummary({
        fromHash,
        toHash,
        summary: validation.summary,
        provider: this.llmGateway.providerName,
        model: this.llmGateway.modelName,
      })
      .catch((cacheError: unknown) => {
        this.logger.warn(
          { snapshotId, err: extractErrorMessage(cacheError) },
          'Best-effort summary cache write failed',
        );
      });

    await this.persistAndTraceOutcome({
      snapshotId,
      competitorId: snapshot.competitorId,
      summary: validation.summary,
      summaryStatus: SummaryStatus.READY,
      summaryReason: null,
      outcome: 'READY',
      provider: generation.provider,
      model: generation.model,
      cacheHit: false,
      latencyMs: generation.latencyMs,
      promptTokens: generation.promptTokens,
      completionTokens: generation.completionTokens,
      promptPreview,
      outputPreview: validation.summary,
    });
    return { status: 'COMPLETED' };
  }

  async summarizeSnapshot(params: {
    snapshotId: string;
    isFinalAttempt: boolean;
    circuitOpenDelays?: number;
  }): Promise<SummarizeSnapshotResult> {
    const lockKey = `${REDIS_KEYS.SUMMARY_LOCK_PREFIX}${params.snapshotId}`;
    const lockTtlMs = this.config.llmTimeoutMs + DOMAIN_CONSTANTS.SUMMARY_LOCK_BUFFER_MS;
    const lockToken = await this.redisInfra.acquireLock(lockKey, lockTtlMs);

    if (!lockToken) {
      return { status: 'COMPLETED' };
    }

    try {
      return await this.runLockedSummarization(
        params.snapshotId,
        params.isFinalAttempt,
        params.circuitOpenDelays ?? 0,
      );
    } finally {
      await this.redisInfra.releaseLock(lockKey, lockToken);
    }
  }
}
