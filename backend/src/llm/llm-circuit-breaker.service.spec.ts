import { PinoLogger } from 'nestjs-pino';
import { AppConfigService } from '../config/app-config.service';
import { LlmCircuitBreakerService } from './llm-circuit-breaker.service';
import { LlmProvider, LlmProviderError } from './llm-provider.interface';

function createMockLogger(): PinoLogger {
  return {
    setContext: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as PinoLogger;
}

function createTestConfig(overrides: Record<string, string> = {}): AppConfigService {
  return new AppConfigService({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/test',
    LLM_TIMEOUT_MS: '1000',
    LLM_CB_VOLUME_THRESHOLD: '3',
    LLM_CB_ERROR_PERCENT: '50',
    LLM_CB_RESET_TIMEOUT_MS: '1000',
    ...overrides,
  });
}

async function waitForCircuitState(
  service: LlmCircuitBreakerService,
  expectedState: ReturnType<LlmCircuitBreakerService['getState']>,
  timeoutMs: number = 3_000,
  pollIntervalMs: number = 25,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (service.getState() === expectedState) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
  const currentState = service.getState();
  if (currentState !== expectedState) {
    throw new Error(
      `Timed out after ${timeoutMs}ms waiting for circuit breaker state '${expectedState}' (last state: '${currentState}')`,
    );
  }
}

describe('LlmCircuitBreakerService (opossum)', () => {
  const prompt = { system: 'sys', user: 'user' };

  it('opens after repeated transient failures, fails fast, and closes after recovery', async () => {
    let shouldFail = true;
    const provider: LlmProvider = {
      name: 'openai',
      model: 'mock-llm',
      generateSummary: jest.fn(async () => {
        if (shouldFail) {
          throw new LlmProviderError('Upstream 500', { transient: true, httpStatus: 500 });
        }
        return { content: 'Price dropped from $39/mo to $29/mo.', provider: 'openai', model: 'mock-llm', latencyMs: 5 };
      }),
    };

    const service = new LlmCircuitBreakerService(
      provider,
      createTestConfig(),
      createMockLogger(),
    );

    try {
      expect(service.getState()).toBe('CLOSED');

      for (let i = 0; i < 3; i += 1) {
        await expect(service.generateSummary(prompt)).rejects.toThrow('Upstream 500');
      }

      expect(service.getState()).toBe('OPEN');

      // Fast-fail while OPEN without invoking provider again
      const callsBeforeOpen = (provider.generateSummary as jest.Mock).mock.calls.length;
      try {
        await service.generateSummary(prompt);
        fail('Expected circuit breaker open error');
      } catch (error) {
        expect(service.isCircuitOpenError(error)).toBe(true);
      }
      expect((provider.generateSummary as jest.Mock).mock.calls.length).toBe(callsBeforeOpen);

      // Wait for resetTimeout to transition to HALF_OPEN, then recover to CLOSED
      shouldFail = false;
      await waitForCircuitState(service, 'HALF_OPEN', 3_000, 25);

      const recovered = await service.generateSummary(prompt);
      expect(recovered.content).toBe('Price dropped from $39/mo to $29/mo.');
      expect(service.getState()).toBe('CLOSED');
    } finally {
      service.onApplicationShutdown();
    }
  });

  it('does not trip the breaker on non-transient 4xx errors', async () => {
    const provider: LlmProvider = {
      name: 'openai',
      model: 'mock-llm',
      generateSummary: jest.fn(async () => {
        throw new LlmProviderError('Invalid API key', { transient: false, httpStatus: 401 });
      }),
    };

    const service = new LlmCircuitBreakerService(
      provider,
      createTestConfig(),
      createMockLogger(),
    );

    try {
      for (let i = 0; i < 5; i += 1) {
        await expect(service.generateSummary(prompt)).rejects.toThrow('Invalid API key');
      }
      expect(service.getState()).toBe('CLOSED');
    } finally {
      service.onApplicationShutdown();
    }
  });
});
