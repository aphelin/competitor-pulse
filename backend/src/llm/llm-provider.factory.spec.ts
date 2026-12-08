import { createLlmProvider } from './llm-provider.factory';
import { LlmProviderError } from './llm-provider.interface';

describe('LlmProviderFactory and Providers', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const samplePrompt = {
    system: 'Summarize changes.',
    user: 'Competitor: acme-crm | Price: $39/mo -> $29/mo',
  };

  it('builds and calls mock and OpenAiCompatibleProvider cleanly without clobbering official defaults', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: 'mock-llm',
          choices: [{ message: { content: 'Price dropped from $39/mo to $29/mo.' } }],
          usage: { prompt_tokens: 40, completion_tokens: 12 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    global.fetch = fetchMock as typeof fetch;

    const provider = createLlmProvider({
      llmProvider: 'mock',
      mockLlmBaseUrl: 'http://localhost:4001/v1',
      llmBaseUrl: undefined,
      llmApiKey: 'test-key',
      llmModel: 'mock-llm',
    });

    const result = await provider.generateSummary(samplePrompt, new AbortController().signal);
    expect(result.provider).toBe('mock');
    expect(result.content).toBe('Price dropped from $39/mo to $29/mo.');
    expect(result.promptTokens).toBe(40);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:4001/v1/chat/completions',
      expect.objectContaining({ method: 'POST', redirect: 'manual' }),
    );
  });

  it('builds and calls AnthropicProvider cleanly using official endpoint when LLM_BASE_URL is unset', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: 'claude-3-5-haiku-latest',
          content: [{ type: 'text', text: 'Price dropped by $10/mo.' }],
          usage: { input_tokens: 55, output_tokens: 9 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    global.fetch = fetchMock as typeof fetch;

    const provider = createLlmProvider({
      llmProvider: 'anthropic',
      mockLlmBaseUrl: 'http://mock-llm:4001/v1',
      llmBaseUrl: undefined,
      llmApiKey: 'ant-key',
      llmModel: 'claude-3-5-haiku-latest',
    });

    const result = await provider.generateSummary(samplePrompt, new AbortController().signal);
    expect(result.provider).toBe('anthropic');
    expect(result.content).toBe('Price dropped by $10/mo.');
    expect(result.completionTokens).toBe(9);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.anthropic.com/v1/messages',
      expect.objectContaining({ method: 'POST', redirect: 'manual' }),
    );
  });

  it('builds and calls GeminiProvider with API key in header (not URL)', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Price reduced to $29/mo.' }] } }],
          usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 8 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    global.fetch = fetchMock as typeof fetch;

    const provider = createLlmProvider({
      llmProvider: 'gemini',
      mockLlmBaseUrl: 'http://mock-llm:4001/v1',
      llmBaseUrl: undefined,
      llmApiKey: 'gem-secret',
      llmModel: 'gemini-2.5-flash',
    });

    const result = await provider.generateSummary(samplePrompt, new AbortController().signal);
    expect(result.provider).toBe('gemini');
    expect(result.content).toBe('Price reduced to $29/mo.');

    const calledUrl = String(fetchMock.mock.calls[0]?.[0]);
    const calledInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(calledUrl).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
    expect(calledUrl).not.toContain('gem-secret');
    expect((calledInit.headers as Record<string, string>)['x-goog-api-key']).toBe('gem-secret');
  });

  it('classifies HTTP 500 as transient, HTTP 401 as non-transient without leaking error body, and malformed JSON schema as non-transient', async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response('oops', { status: 500 })) as typeof fetch;
    const provider = createLlmProvider({
      llmProvider: 'openai',
      mockLlmBaseUrl: 'http://mock-llm:4001/v1',
      llmBaseUrl: 'http://localhost:4001/v1',
      llmApiKey: 'sk-super-secret',
      llmModel: 'mock-llm',
    });

    await expect(
      provider.generateSummary(samplePrompt, new AbortController().signal),
    ).rejects.toMatchObject({ transient: true, httpStatus: 500 });

    global.fetch = jest
      .fn()
      .mockResolvedValue(
        new Response('Invalid API key provided: sk-super-secret', { status: 401 }),
      ) as typeof fetch;

    try {
      await provider.generateSummary(samplePrompt, new AbortController().signal);
      fail('Expected 401 LlmProviderError');
    } catch (err) {
      expect(err).toBeInstanceOf(LlmProviderError);
      expect((err as LlmProviderError).transient).toBe(false);
      expect((err as LlmProviderError).message).toBe('openai HTTP 401');
      expect((err as LlmProviderError).message).not.toContain('sk-super-secret');
    }

    global.fetch = jest
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify(null), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ) as typeof fetch;

    await expect(
      provider.generateSummary(samplePrompt, new AbortController().signal),
    ).rejects.toMatchObject({ transient: false });
  });
});
