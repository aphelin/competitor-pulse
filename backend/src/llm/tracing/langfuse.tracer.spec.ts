import { PinoLogger } from 'nestjs-pino';
import { LangfuseTracer } from './langfuse.tracer';
import { LlmTraceEvent, LlmTracer } from './llm-tracer.interface';

function createMockLogger(): PinoLogger {
  return {
    setContext: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as PinoLogger;
}

const SAMPLE_EVENT: LlmTraceEvent = {
  snapshotId: 'snap-123',
  competitorId: 'acme-crm',
  provider: 'openai',
  model: 'gpt-4o-mini',
  outcome: 'READY',
  cacheHit: false,
  circuitState: 'CLOSED',
  latencyMs: 140,
  promptTokens: 120,
  completionTokens: 25,
  promptPreview: 'Competitor: acme-crm | Changed: PRICE',
  outputPreview: 'Price dropped from $39/mo to $29/mo.',
};

describe('LangfuseTracer', () => {
  const originalFetch = global.fetch;
  const activeTimers: NodeJS.Timeout[] = [];

  afterEach(() => {
    for (const timer of activeTimers.splice(0)) {
      clearTimeout(timer);
    }
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('resolves in <50ms via fire-and-forget even when Langfuse HTTP ingestion takes 2000ms', async () => {
    const fallbackTracer: jest.Mocked<LlmTracer> = {
      recordGeneration: jest.fn().mockResolvedValue(undefined),
    };
    const logger = createMockLogger();

    const fetchMock = jest.fn(
      () =>
        new Promise<Response>((resolve) => {
          const timer = setTimeout(() => {
            resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
          }, 2_000);
          timer.unref();
          activeTimers.push(timer);
        }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const tracer = new LangfuseTracer(
      {
        publicKey: 'pk-test',
        secretKey: 'sk-test',
        baseUrl: 'https://langfuse.example.test',
      },
      fallbackTracer,
      logger,
    );

    const startedAt = performance.now();
    await tracer.recordGeneration(SAMPLE_EVENT);
    const elapsedMs = performance.now() - startedAt;

    expect(fallbackTracer.recordGeneration).toHaveBeenCalledWith(SAMPLE_EVENT);
    expect(elapsedMs).toBeLessThan(50);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://langfuse.example.test/api/public/ingestion',
      expect.objectContaining({
        method: 'POST',
        redirect: 'manual',
        headers: expect.objectContaining({
          'content-type': 'application/json',
          authorization: `Basic ${Buffer.from('pk-test:sk-test').toString('base64')}`,
        }),
      }),
    );
  });

  it('swallows background network failures cleanly with zero unhandled rejections', async () => {
    const fallbackTracer: jest.Mocked<LlmTracer> = {
      recordGeneration: jest.fn().mockResolvedValue(undefined),
    };
    const logger = createMockLogger();
    const unhandledRejections: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;

      const tracer = new LangfuseTracer(
        {
          publicKey: 'pk-test',
          secretKey: 'sk-test',
          baseUrl: 'https://langfuse.example.test',
        },
        fallbackTracer,
        logger,
      );

      await expect(tracer.recordGeneration(SAMPLE_EVENT)).resolves.toBeUndefined();

      // Flush microtask queue so the background export catch block runs
      await new Promise((resolve) => setImmediate(resolve));

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ snapshotId: 'snap-123', err: 'ECONNREFUSED' }),
        expect.stringContaining('Langfuse trace export failed'),
      );
      expect(unhandledRejections).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('logs non-2xx Langfuse responses and cancels the response body in the background', async () => {
    const fallbackTracer: jest.Mocked<LlmTracer> = {
      recordGeneration: jest.fn().mockResolvedValue(undefined),
    };
    const logger = createMockLogger();
    const cancelMock = jest.fn().mockResolvedValue(undefined);

    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 503,
      body: { cancel: cancelMock },
    }) as unknown as typeof fetch;

    const tracer = new LangfuseTracer(
      {
        publicKey: 'pk-test',
        secretKey: 'sk-test',
        baseUrl: 'https://langfuse.example.test',
      },
      fallbackTracer,
      logger,
    );

    await tracer.recordGeneration(SAMPLE_EVENT);
    await new Promise((resolve) => setImmediate(resolve));

    expect(logger.warn).toHaveBeenCalledWith(
      { status: 503, snapshotId: 'snap-123' },
      'Langfuse ingestion returned non-2xx status',
    );
    expect(cancelMock).toHaveBeenCalledTimes(1);
  });
});
