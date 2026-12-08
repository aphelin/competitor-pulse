import { ListingVersion, PollStatus, SummaryStatus } from '@prisma/client';
import { DelayedError, Job } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { DOMAIN_CONSTANTS, SUMMARY_REASONS } from '../common/constants';
import { AppConfigService } from '../config/app-config.service';
import { LlmUsageRepository } from '../database/repositories/llm-usage.repository';
import {
  SnapshotForSummarization,
  SnapshotRepository,
} from '../database/repositories/snapshot.repository';
import { CircuitState, LlmGateway } from '../llm/llm-gateway.interface';
import { LlmTracer } from '../llm/tracing/llm-tracer.interface';
import { RedisInfraPort } from '../rate-limit/redis-infra.service';
import { SnapshotSummarizationService } from './snapshot-summarization.service';
import { SummarizeSnapshotJobData } from './summarization-queue.service';
import { SummarizeSnapshotProcessor } from './summarize-snapshot.processor';

function createMockLogger(): PinoLogger {
  return {
    setContext: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as PinoLogger;
}

function createTestConfig(): AppConfigService {
  return new AppConfigService({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/test',
    LLM_TIMEOUT_MS: '5000',
    LLM_DAILY_CAP: '100',
    LLM_CB_RESET_TIMEOUT_MS: '30000',
  });
}

function createVersion(overrides: Partial<ListingVersion> = {}): ListingVersion {
  return {
    id: 'ver-1',
    contentHash: 'hash-1',
    title: 'Acme CRM',
    tagline: 'Simple CRM',
    priceDisplay: '$39/mo',
    priceCanonical: { isFree: false, amountMinorUnits: 3900, currency: 'USD', period: 'month' },
    description: 'Track leads.',
    createdAt: new Date('2026-12-07T00:00:00.000Z'),
    ...overrides,
  };
}

function createPendingSnapshot(): SnapshotForSummarization {
  const previousVersion = createVersion({
    id: 'ver-prev',
    contentHash: 'hash-from',
    priceDisplay: '$39/mo',
    priceCanonical: { isFree: false, amountMinorUnits: 3900, currency: 'USD', period: 'month' },
  });
  const version = createVersion({
    id: 'ver-curr',
    contentHash: 'hash-to',
    priceDisplay: '$29/mo',
    priceCanonical: { isFree: false, amountMinorUnits: 2900, currency: 'USD', period: 'month' },
  });

  return {
    id: 'snap-1',
    competitorId: 'acme-crm',
    fetchedAt: new Date('2026-12-07T01:00:00.000Z'),
    pollStatus: PollStatus.OK,
    versionId: version.id,
    previousVersionId: previousVersion.id,
    partialPayload: null,
    changed: true,
    changeTypes: ['PRICE'],
    summary: null,
    summaryStatus: SummaryStatus.PENDING,
    summaryReason: SUMMARY_REASONS.PENDING,
    errorMessage: null,
    httpStatus: 200,
    latencyMs: 25,
    version,
    previousVersion,
  };
}

function createHarness(options: {
  circuitState?: CircuitState;
  providerName?: string;
  modelName?: string;
} = {}) {
  let state: CircuitState = options.circuitState ?? 'CLOSED';

  const snapshotRepo = {
    findActiveForSummarization: jest.fn().mockResolvedValue(createPendingSnapshot()),
    updateSummaryFromPending: jest.fn().mockResolvedValue(true),
  } as unknown as jest.Mocked<SnapshotRepository>;

  const llmUsageRepo = {
    findCachedSummary: jest.fn().mockResolvedValue(null),
    saveCachedSummary: jest.fn().mockResolvedValue(undefined),
    tryReserveDailySlot: jest.fn().mockResolvedValue(true),
    releaseDailySlot: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<LlmUsageRepository>;

  const llmGateway: jest.Mocked<LlmGateway> = {
    providerName: options.providerName ?? 'openai',
    modelName: options.modelName ?? 'gpt-4o-mini',
    getState: jest.fn(() => state),
    isCircuitOpenError: jest.fn((err: unknown) => {
      return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'EOPENBREAKER';
    }),
    isShutdownError: jest.fn((_err: unknown) => false),
    generateSummary: jest.fn(),
  };

  const tracer: jest.Mocked<LlmTracer> = {
    recordGeneration: jest.fn().mockResolvedValue(undefined),
  };

  const redisInfra: jest.Mocked<RedisInfraPort> = {
    acquireLock: jest.fn().mockResolvedValue('lock-token'),
    releaseLock: jest.fn().mockResolvedValue(undefined),
    checkConnection: jest.fn().mockResolvedValue(true),
  };

  const config = createTestConfig();
  const logger = createMockLogger();
  const service = new SnapshotSummarizationService(
    snapshotRepo,
    llmUsageRepo,
    llmGateway,
    tracer,
    redisInfra,
    config,
    logger,
  );

  return {
    service,
    snapshotRepo,
    llmUsageRepo,
    llmGateway,
    tracer,
    redisInfra,
    config,
    logger,
    setState: (next: CircuitState) => {
      state = next;
    },
  };
}

describe('SnapshotSummarizationService & SummarizeSnapshotProcessor', () => {
  it('scopes summary_cache reads and writes by configured provider and model', async () => {
    const { service, llmUsageRepo, llmGateway, snapshotRepo } = createHarness({
      providerName: 'openai',
      modelName: 'gpt-4o-mini',
    });

    llmGateway.generateSummary.mockResolvedValue({
      content: 'Price dropped from $39/mo to $29/mo.',
      provider: 'openai',
      model: 'gpt-4o-mini-2024-07-18',
      latencyMs: 120,
      promptTokens: 80,
      completionTokens: 15,
    });

    const result = await service.summarizeSnapshot({
      snapshotId: 'snap-1',
      isFinalAttempt: false,
    });

    expect(result).toEqual({ status: 'COMPLETED' });
    expect(llmUsageRepo.findCachedSummary).toHaveBeenCalledWith(
      'hash-from',
      'hash-to',
      'openai',
      'gpt-4o-mini',
    );
    expect(llmUsageRepo.saveCachedSummary).toHaveBeenCalledWith({
      fromHash: 'hash-from',
      toHash: 'hash-to',
      summary: 'Price dropped from $39/mo to $29/mo.',
      provider: 'openai',
      model: 'gpt-4o-mini',
    });
    expect(snapshotRepo.updateSummaryFromPending).toHaveBeenCalledWith(
      'snap-1',
      expect.objectContaining({
        summaryStatus: SummaryStatus.READY,
        summaryReason: null,
      }),
    );
  });

  it('defers pre-flight OPEN circuit breaker while under cap and marks terminal FAILED at cap', async () => {
    const { service, snapshotRepo, llmUsageRepo, llmGateway } = createHarness({
      circuitState: 'OPEN',
    });

    // Under cap (0, 1, 2 < 3) -> stays PENDING with CIRCUIT_OPEN_DEFERRED and signals deferral
    for (let delays = 0; delays < DOMAIN_CONSTANTS.LLM_CB_MAX_DEFER_ATTEMPTS; delays += 1) {
      snapshotRepo.updateSummaryFromPending.mockClear();
      const result = await service.summarizeSnapshot({
        snapshotId: 'snap-1',
        isFinalAttempt: false,
        circuitOpenDelays: delays,
      });

      expect(result).toEqual({ status: 'DEFER_CIRCUIT_OPEN' });
      expect(llmUsageRepo.tryReserveDailySlot).not.toHaveBeenCalled();
      expect(llmGateway.generateSummary).not.toHaveBeenCalled();
      expect(snapshotRepo.updateSummaryFromPending).toHaveBeenCalledWith('snap-1', {
        summary: null,
        summaryStatus: SummaryStatus.PENDING,
        summaryReason: SUMMARY_REASONS.CIRCUIT_OPEN_DEFERRED,
        errorMessage: null,
      });
    }

    // At cap (3 >= 3) -> marks terminal FAILED with CIRCUIT_OPEN
    snapshotRepo.updateSummaryFromPending.mockClear();
    const terminalResult = await service.summarizeSnapshot({
      snapshotId: 'snap-1',
      isFinalAttempt: true,
      circuitOpenDelays: DOMAIN_CONSTANTS.LLM_CB_MAX_DEFER_ATTEMPTS,
    });

    expect(terminalResult).toEqual({ status: 'COMPLETED' });
    expect(snapshotRepo.updateSummaryFromPending).toHaveBeenCalledWith('snap-1', {
      summary: null,
      summaryStatus: SummaryStatus.FAILED,
      summaryReason: SUMMARY_REASONS.CIRCUIT_OPEN,
      errorMessage: 'LLM circuit breaker is open',
    });
  });

  it('refunds reserved quota and defers when generateSummary throws EOPENBREAKER while circuit is OPEN', async () => {
    const { service, snapshotRepo, llmUsageRepo, llmGateway, setState } = createHarness({
      circuitState: 'CLOSED',
    });

    const openError = Object.assign(new Error('Breaker is open'), { code: 'EOPENBREAKER' });
    llmGateway.generateSummary.mockImplementation(async () => {
      setState('OPEN');
      throw openError;
    });

    // Under cap -> refunds daily quota slot and defers in PENDING
    const deferred = await service.summarizeSnapshot({
      snapshotId: 'snap-1',
      isFinalAttempt: false,
      circuitOpenDelays: 1,
    });

    expect(deferred).toEqual({ status: 'DEFER_CIRCUIT_OPEN' });
    expect(llmUsageRepo.tryReserveDailySlot).toHaveBeenCalledTimes(1);
    expect(llmUsageRepo.releaseDailySlot).toHaveBeenCalledTimes(1);
    expect(snapshotRepo.updateSummaryFromPending).toHaveBeenCalledWith('snap-1', {
      summary: null,
      summaryStatus: SummaryStatus.PENDING,
      summaryReason: SUMMARY_REASONS.CIRCUIT_OPEN_DEFERRED,
      errorMessage: null,
    });

    // At cap -> refunds daily quota slot and marks terminal FAILED
    setState('CLOSED');
    snapshotRepo.updateSummaryFromPending.mockClear();
    const failed = await service.summarizeSnapshot({
      snapshotId: 'snap-1',
      isFinalAttempt: true,
      circuitOpenDelays: DOMAIN_CONSTANTS.LLM_CB_MAX_DEFER_ATTEMPTS,
    });

    expect(failed).toEqual({ status: 'COMPLETED' });
    expect(llmUsageRepo.releaseDailySlot).toHaveBeenCalledTimes(2);
    expect(snapshotRepo.updateSummaryFromPending).toHaveBeenCalledWith('snap-1', {
      summary: null,
      summaryStatus: SummaryStatus.FAILED,
      summaryReason: SUMMARY_REASONS.CIRCUIT_OPEN,
      errorMessage: 'Breaker is open',
    });
  });

  it('moves BullMQ job to delayed with incremented circuitOpenDelays and throws DelayedError on deferral', async () => {
    const config = createTestConfig();
    const mockService = {
      summarizeSnapshot: jest.fn().mockResolvedValue({ status: 'DEFER_CIRCUIT_OPEN' }),
    } as unknown as SnapshotSummarizationService;

    const processor = new SummarizeSnapshotProcessor(mockService, config, createMockLogger());

    const job = {
      data: { snapshotId: 'snap-1', circuitOpenDelays: 1 },
      opts: { attempts: 3 },
      attemptsMade: 0,
      updateData: jest.fn().mockResolvedValue(undefined),
      moveToDelayed: jest.fn().mockResolvedValue(undefined),
    } as unknown as Job<SummarizeSnapshotJobData>;

    const beforeMs = Date.now();
    await expect(processor.process(job, 'worker-token')).rejects.toBeInstanceOf(DelayedError);

    expect(mockService.summarizeSnapshot).toHaveBeenCalledWith({
      snapshotId: 'snap-1',
      isFinalAttempt: false,
      circuitOpenDelays: 1,
    });
    expect(job.updateData).toHaveBeenCalledWith({
      snapshotId: 'snap-1',
      circuitOpenDelays: 2,
    });
    expect(job.moveToDelayed).toHaveBeenCalledTimes(1);
    const [delayedUntil, passedToken] = (job.moveToDelayed as jest.Mock).mock.calls[0] as [
      number,
      string,
    ];
    expect(delayedUntil).toBeGreaterThanOrEqual(beforeMs + config.llmCircuitBreakerResetTimeoutMs);
    expect(delayedUntil).toBeLessThanOrEqual(
      Date.now() + config.llmCircuitBreakerResetTimeoutMs + DOMAIN_CONSTANTS.LLM_CB_DEFER_JITTER_MS,
    );
    expect(passedToken).toBe('worker-token');
  });
});
