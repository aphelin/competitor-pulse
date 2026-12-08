import { AppConfigService } from '../config/app-config.service';
import { LlmProvider } from './llm-provider.interface';
import { AnthropicProvider } from './providers/anthropic.provider';
import { GeminiProvider } from './providers/gemini.provider';
import { OpenAiCompatibleProvider } from './providers/openai-compatible.provider';

export function createLlmProvider(
  config: Pick<
    AppConfigService,
    'llmProvider' | 'llmBaseUrl' | 'mockLlmBaseUrl' | 'llmApiKey' | 'llmModel'
  >,
): LlmProvider {
  const sharedOptions = {
    apiKey: config.llmApiKey,
    model: config.llmModel,
  };

  switch (config.llmProvider) {
    case 'mock':
      return new OpenAiCompatibleProvider({
        ...sharedOptions,
        providerName: 'mock',
        baseUrl: config.llmBaseUrl ?? config.mockLlmBaseUrl,
      });
    case 'openai':
      return new OpenAiCompatibleProvider({
        ...sharedOptions,
        providerName: 'openai',
        baseUrl: config.llmBaseUrl,
      });
    case 'anthropic':
      return new AnthropicProvider({
        ...sharedOptions,
        baseUrl: config.llmBaseUrl,
      });
    case 'gemini':
      return new GeminiProvider({
        ...sharedOptions,
        baseUrl: config.llmBaseUrl,
      });
  }
}
