import { randomUUID } from 'node:crypto';
import { PinoLogger } from 'nestjs-pino';
import { DOMAIN_CONSTANTS } from '../../common/constants';
import { extractErrorMessage } from '../../common/error-utils';
import { LlmTraceEvent, LlmTracer } from './llm-tracer.interface';

export interface LangfuseTracerOptions {
  readonly publicKey: string;
  readonly secretKey: string;
  readonly baseUrl: string;
}

export class LangfuseTracer implements LlmTracer {
  private readonly authHeader: string;

  constructor(
    private readonly options: LangfuseTracerOptions,
    private readonly fallbackTracer: LlmTracer,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(LangfuseTracer.name);
    const encoded = Buffer.from(`${options.publicKey}:${options.secretKey}`).toString('base64');
    this.authHeader = `Basic ${encoded}`;
  }

  async recordGeneration(event: LlmTraceEvent): Promise<void> {
    await this.fallbackTracer.recordGeneration(event);
    void this.exportToLangfuse(event);
  }

  private buildBatchPayload(event: LlmTraceEvent): Record<string, unknown> {
    const nowIso = new Date().toISOString();
    const traceId = randomUUID();
    const generationId = randomUUID();

    return {
      batch: [
        {
          id: randomUUID(),
          type: 'trace-create',
          timestamp: nowIso,
          body: {
            id: traceId,
            name: 'competitor-change-summary',
            metadata: {
              snapshotId: event.snapshotId,
              competitorId: event.competitorId,
              outcome: event.outcome,
              cacheHit: event.cacheHit,
              circuitState: event.circuitState,
            },
          },
        },
        {
          id: randomUUID(),
          type: 'generation-create',
          timestamp: nowIso,
          body: {
            id: generationId,
            traceId,
            name: `${event.provider}:${event.model}`,
            model: event.model,
            input: event.promptPreview,
            output: event.outputPreview ?? event.errorMessage ?? null,
            level: event.outcome === 'READY' || event.outcome === 'CACHED' ? 'DEFAULT' : 'ERROR',
            statusMessage: event.errorMessage,
            usage:
              event.promptTokens !== undefined || event.completionTokens !== undefined
                ? {
                    input: event.promptTokens ?? 0,
                    output: event.completionTokens ?? 0,
                  }
                : undefined,
            metadata: {
              latencyMs: event.latencyMs,
              outcome: event.outcome,
            },
          },
        },
      ],
    };
  }

  private async exportToLangfuse(event: LlmTraceEvent): Promise<void> {
    try {
      const batchPayload = this.buildBatchPayload(event);
      const response = await fetch(`${this.options.baseUrl}/api/public/ingestion`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: this.authHeader,
        },
        body: JSON.stringify(batchPayload),
        redirect: 'manual',
        signal: AbortSignal.timeout(DOMAIN_CONSTANTS.LLM_TRACER_TIMEOUT_MS),
      });

      try {
        if (!response.ok) {
          this.logger.warn(
            { status: response.status, snapshotId: event.snapshotId },
            'Langfuse ingestion returned non-2xx status',
          );
        }
      } finally {
        await response.body?.cancel().catch(() => undefined);
      }
    } catch (error: unknown) {
      try {
        this.logger.warn(
          { err: extractErrorMessage(error), snapshotId: event.snapshotId },
          'Langfuse trace export failed (ignored to protect summarization)',
        );
      } catch {
        // Never allow background tracing errors to surface as unhandled rejections
      }
    }
  }
}
