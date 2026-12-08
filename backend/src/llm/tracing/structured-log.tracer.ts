import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { LlmTraceEvent, LlmTracer } from './llm-tracer.interface';

@Injectable()
export class StructuredLogTracer implements LlmTracer {
  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(StructuredLogTracer.name);
  }

  async recordGeneration(event: LlmTraceEvent): Promise<void> {
    const payload = {
      event: 'llm.generation',
      snapshotId: event.snapshotId,
      competitorId: event.competitorId,
      provider: event.provider,
      model: event.model,
      outcome: event.outcome,
      cacheHit: event.cacheHit,
      circuitState: event.circuitState,
      latencyMs: event.latencyMs,
      promptTokens: event.promptTokens,
      completionTokens: event.completionTokens,
      errorMessage: event.errorMessage,
    };

    if (event.outcome === 'FAILED' || event.outcome === 'CIRCUIT_OPEN') {
      this.logger.warn(payload, 'LLM generation failed or blocked by circuit breaker');
      return;
    }

    this.logger.info(payload, 'LLM generation trace recorded');
  }
}
