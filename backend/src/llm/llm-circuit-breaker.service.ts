import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import CircuitBreaker from 'opossum';
import { DI_TOKENS, DOMAIN_CONSTANTS } from '../common/constants';
import { AppConfigService } from '../config/app-config.service';
import { LlmPrompt } from '../domain/llm-prompt.builder';
import { CircuitState, LlmGateway } from './llm-gateway.interface';
import {
  LlmGenerationResult,
  LlmProvider,
  LlmProviderError,
} from './llm-provider.interface';

const OPEN_BREAKER_ERROR_CODE = 'EOPENBREAKER';
const SHUTDOWN_BREAKER_ERROR_CODE = 'ESHUTDOWN';

@Injectable()
export class LlmCircuitBreakerService implements LlmGateway, OnApplicationShutdown {
  private readonly breaker: CircuitBreaker<[LlmPrompt], LlmGenerationResult>;

  constructor(
    @Inject(DI_TOKENS.LLM_PROVIDER) private readonly provider: LlmProvider,
    private readonly config: AppConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(LlmCircuitBreakerService.name);

    const action = async (prompt: LlmPrompt): Promise<LlmGenerationResult> => {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => {
        controller.abort();
      }, this.config.llmTimeoutMs);
      timeoutHandle.unref();

      try {
        return await this.provider.generateSummary(prompt, controller.signal);
      } finally {
        clearTimeout(timeoutHandle);
      }
    };

    const rollingCountTimeout = Math.max(
      DOMAIN_CONSTANTS.LLM_CB_MIN_ROLLING_TIMEOUT_MS,
      this.config.llmTimeoutMs * DOMAIN_CONSTANTS.LLM_CB_ROLLING_TIMEOUT_MULTIPLIER,
    );

    this.breaker = new CircuitBreaker(action, {
      name: `llm-${this.provider.name}`,
      timeout: this.config.llmTimeoutMs + DOMAIN_CONSTANTS.LLM_CB_TIMEOUT_BUFFER_MS,
      rollingCountTimeout,
      rollingCountBuckets: DOMAIN_CONSTANTS.LLM_CB_ROLLING_BUCKETS,
      volumeThreshold: this.config.llmCircuitBreakerVolumeThreshold,
      errorThresholdPercentage: this.config.llmCircuitBreakerErrorPercent,
      resetTimeout: this.config.llmCircuitBreakerResetTimeoutMs,
      errorFilter: (err: unknown): boolean =>
        err instanceof LlmProviderError && !err.transient,
    });

    this.breaker.on('open', () => {
      this.logger.error(
        {
          provider: this.provider.name,
          model: this.provider.model,
          resetTimeoutMs: this.config.llmCircuitBreakerResetTimeoutMs,
        },
        'LLM circuit breaker OPENED due to repeated failures',
      );
    });

    this.breaker.on('halfOpen', () => {
      this.logger.warn(
        { provider: this.provider.name, model: this.provider.model },
        'LLM circuit breaker HALF_OPEN — probing provider health',
      );
    });

    this.breaker.on('close', () => {
      this.logger.info(
        { provider: this.provider.name, model: this.provider.model },
        'LLM circuit breaker CLOSED — provider healthy',
      );
    });
  }

  onApplicationShutdown(): void {
    this.breaker.shutdown();
  }

  get providerName(): string {
    return this.provider.name;
  }

  get modelName(): string {
    return this.provider.model;
  }

  getState(): CircuitState {
    if (this.breaker.opened) {
      return 'OPEN';
    }
    if (this.breaker.halfOpen) {
      return 'HALF_OPEN';
    }
    return 'CLOSED';
  }

  private getErrorCode(error: unknown): string | null {
    if (typeof error !== 'object' || error === null || !('code' in error)) {
      return null;
    }
    const maybeCode = (error as { code?: unknown }).code;
    return typeof maybeCode === 'string' ? maybeCode : null;
  }

  isCircuitOpenError(error: unknown): boolean {
    return this.getErrorCode(error) === OPEN_BREAKER_ERROR_CODE;
  }

  isShutdownError(error: unknown): boolean {
    return this.getErrorCode(error) === SHUTDOWN_BREAKER_ERROR_CODE;
  }

  async generateSummary(prompt: LlmPrompt): Promise<LlmGenerationResult> {
    return this.breaker.fire(prompt);
  }
}
