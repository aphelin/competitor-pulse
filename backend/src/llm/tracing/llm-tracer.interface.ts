import { CircuitState } from '../llm-gateway.interface';

export type LlmTraceOutcome =
  | 'READY'
  | 'CACHED'
  | 'CAP_REACHED'
  | 'FAILED'
  | 'CIRCUIT_OPEN'
  | 'INVALID_OUTPUT';

export interface LlmTraceEvent {
  readonly snapshotId: string;
  readonly competitorId: string;
  readonly provider: string;
  readonly model: string;
  readonly outcome: LlmTraceOutcome;
  readonly cacheHit: boolean;
  readonly circuitState: CircuitState;
  readonly latencyMs: number;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly errorMessage?: string;
  readonly promptPreview?: string;
  readonly outputPreview?: string;
}

export interface LlmTracer {
  recordGeneration(event: LlmTraceEvent): Promise<void>;
}
