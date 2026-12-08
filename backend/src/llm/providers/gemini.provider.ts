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

const geminiResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z.array(z.object({ text: z.string().optional() })).optional(),
          })
          .optional(),
      }),
    )
    .min(1),
  usageMetadata: z
    .object({
      promptTokenCount: z.number().optional(),
      candidatesTokenCount: z.number().optional(),
    })
    .optional(),
});

export class GeminiProvider implements LlmProvider {
  readonly name = 'gemini';
  readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(options: LlmProviderOptions) {
    this.baseUrl = stripTrailingSlashes(
      options.baseUrl ?? LLM_GENERATION_DEFAULTS.GEMINI_DEFAULT_BASE_URL,
    );
    this.apiKey = options.apiKey;
    this.model = options.model;
  }

  async generateSummary(prompt: LlmPrompt, signal: AbortSignal): Promise<LlmGenerationResult> {
    const url = `${this.baseUrl}/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
    const { data, latencyMs } = await postLlmJson({
      url,
      headers: {
        'x-goog-api-key': this.apiKey,
      },
      body: {
        systemInstruction: {
          parts: [{ text: prompt.system }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt.user }],
          },
        ],
        generationConfig: {
          temperature: LLM_GENERATION_DEFAULTS.TEMPERATURE,
          maxOutputTokens: LLM_GENERATION_DEFAULTS.MAX_OUTPUT_TOKENS,
        },
      },
      signal,
      providerName: this.name,
    });

    const parsed = geminiResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new LlmProviderError('Gemini response failed schema validation', {
        transient: false,
      });
    }

    const text = parsed.data.candidates[0]?.content?.parts
      ?.map((part) => part.text ?? '')
      .join('')
      .trim();

    if (!text) {
      throw new LlmProviderError('Gemini response missing candidate text content', {
        transient: false,
      });
    }

    return {
      content: text,
      provider: this.name,
      model: this.model,
      promptTokens: parsed.data.usageMetadata?.promptTokenCount,
      completionTokens: parsed.data.usageMetadata?.candidatesTokenCount,
      latencyMs,
    };
  }
}
