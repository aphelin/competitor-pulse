import { LlmPrompt } from '../domain/llm-prompt.builder';
import { LlmGenerationResult } from './llm-provider.interface';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface LlmGateway {
  readonly providerName: string;
  readonly modelName: string;
  getState(): CircuitState;
  isCircuitOpenError(error: unknown): boolean;
  isShutdownError(error: unknown): boolean;
  generateSummary(prompt: LlmPrompt): Promise<LlmGenerationResult>;
}
