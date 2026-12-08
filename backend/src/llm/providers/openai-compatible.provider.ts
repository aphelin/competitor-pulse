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

const openAiResponseSchema = z.object({
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        message: z
          .object({
            content: z.string().nullable().optional(),
          })
          .optional(),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
    })
    .optional(),
});

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name: string;
  readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(options: LlmProviderOptions) {
    this.name = options.providerName ?? 'openai';
    this.baseUrl = stripTrailingSlashes(
      options.baseUrl ?? LLM_GENERATION_DEFAULTS.OPENAI_DEFAULT_BASE_URL,
    );
    this.apiKey = options.apiKey;
    this.model = options.model;
  }

  async generateSummary(prompt: LlmPrompt, signal: AbortSignal): Promise<LlmGenerationResult> {
    const { data, latencyMs } = await postLlmJson({
      url: `${this.baseUrl}/chat/completions`,
      headers: {
        authorization: `Bearer ${this.apiKey}`,
      },
      body: {
        model: this.model,
        temperature: LLM_GENERATION_DEFAULTS.TEMPERATURE,
        max_tokens: LLM_GENERATION_DEFAULTS.MAX_OUTPUT_TOKENS,
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
      },
      signal,
      providerName: this.name,
    });

    const parsed = openAiResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new LlmProviderError('OpenAI-compatible response failed schema validation', {
        transient: false,
      });
    }

    const content = parsed.data.choices[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new LlmProviderError('OpenAI-compatible response missing choices[0].message.content', {
        transient: false,
      });
    }

    return {
      content,
      provider: this.name,
      model: parsed.data.model ?? this.model,
      promptTokens: parsed.data.usage?.prompt_tokens,
      completionTokens: parsed.data.usage?.completion_tokens,
      latencyMs,
    };
  }
}
