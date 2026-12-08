import { z } from 'zod';
import { stripTrailingSlashes } from '../../common/url-utils';
import { LlmPrompt } from '../../domain/llm-prompt.builder';
import { postLlmJson } from '../llm-http.client';
import {
  LLM_GENERATION_DEFAULTS,
  LlmGenerationResult,
  LlmProvider,
  LlmProviderError,
  LlmProviderOptions,
} from '../llm-provider.interface';

const anthropicResponseSchema = z.object({
  model: z.string().optional(),
  content: z
    .array(
      z.object({
        type: z.string().optional(),
        text: z.string().optional(),
      }),
    )
    .min(1),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
    })
    .optional(),
});

export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic';
  readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(options: LlmProviderOptions) {
    this.baseUrl = stripTrailingSlashes(
      options.baseUrl ?? LLM_GENERATION_DEFAULTS.ANTHROPIC_DEFAULT_BASE_URL,
    );
    this.apiKey = options.apiKey;
    this.model = options.model;
  }

  async generateSummary(prompt: LlmPrompt, signal: AbortSignal): Promise<LlmGenerationResult> {
    const { data, latencyMs } = await postLlmJson({
      url: `${this.baseUrl}/v1/messages`,
      headers: {
        'x-api-key': this.apiKey,
        'anthropic-version': LLM_GENERATION_DEFAULTS.ANTHROPIC_API_VERSION,
      },
      body: {
        model: this.model,
        max_tokens: LLM_GENERATION_DEFAULTS.MAX_OUTPUT_TOKENS,
        temperature: LLM_GENERATION_DEFAULTS.TEMPERATURE,
        system: prompt.system,
        messages: [{ role: 'user', content: prompt.user }],
      },
      signal,
      providerName: this.name,
    });

    const parsed = anthropicResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new LlmProviderError('Anthropic response failed schema validation', {
        transient: false,
      });
    }

    const textBlock = parsed.data.content.find(
      (block) => block.type === 'text' && typeof block.text === 'string' && block.text.length > 0,
    );
    if (!textBlock?.text) {
      throw new LlmProviderError('Anthropic response missing text content block', {
        transient: false,
      });
    }

    return {
      content: textBlock.text,
      provider: this.name,
      model: parsed.data.model ?? this.model,
      promptTokens: parsed.data.usage?.input_tokens,
      completionTokens: parsed.data.usage?.output_tokens,
      latencyMs,
    };
  }
}
