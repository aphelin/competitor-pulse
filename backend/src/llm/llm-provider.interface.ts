import { LlmPrompt } from '../domain/llm-prompt.builder';

export const LLM_GENERATION_DEFAULTS = {
  TEMPERATURE: 0.2,
  MAX_OUTPUT_TOKENS: 200,
  OPENAI_DEFAULT_BASE_URL: 'https://api.openai.com/v1',
  ANTHROPIC_DEFAULT_BASE_URL: 'https://api.anthropic.com',
  ANTHROPIC_API_VERSION: '2023-06-01',
  GEMINI_DEFAULT_BASE_URL: 'https://generativelanguage.googleapis.com',
} as const;

export interface LlmProviderOptions {
  readonly baseUrl?: string;
  readonly apiKey: string;
  readonly model: string;
  readonly providerName?: string;
}

export interface LlmGenerationResult {
  readonly content: string;
  readonly provider: string;
  readonly model: string;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly latencyMs: number;
}

export class LlmProviderError extends Error {
  readonly transient: boolean;
  readonly httpStatus?: number;

  constructor(message: string, options: { transient: boolean; httpStatus?: number }) {
    super(message);
    this.name = 'LlmProviderError';
    this.transient = options.transient;
    this.httpStatus = options.httpStatus;
  }
}

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  generateSummary(prompt: LlmPrompt, signal: AbortSignal): Promise<LlmGenerationResult>;
}
