import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { ChildProcess, spawn } from 'node:child_process';
import { resolve } from 'node:path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureNestApp } from '../src/bootstrap';
import { DI_TOKENS, QUEUE_NAMES, REDIS_KEYS } from '../src/common/constants';
import { AppConfigService } from '../src/config/app-config.service';
import { PrismaService } from '../src/database/prisma.service';
import { getUtcDateKey } from '../src/database/repositories/llm-usage.repository';
import { RedisInfraPort } from '../src/rate-limit/redis-infra.service';

const TEST_SOURCE_PORT = 14002;
const TEST_LLM_PORT = 14001;
const TEST_SOURCE_URL = `http://127.0.0.1:${TEST_SOURCE_PORT}`;
const TEST_LLM_URL = `http://127.0.0.1:${TEST_LLM_PORT}`;

const WAIT_TIMEOUT_MS = 25_000;
const WAIT_STEP_MS = 150;

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

async function waitForHealth(url: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Retry until ready
    }
    await sleep(100);
  }
  throw new Error(`Service at ${url} did not become healthy`);
}

async function waitUntil<T>(
  label: string,
  check: () => Promise<T | null | undefined | false>,
  timeoutMs: number = WAIT_TIMEOUT_MS,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) {
      return result;
    }
    await sleep(WAIT_STEP_MS);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function postControl(baseUrl: string, path: string, body: Record<string, unknown> = {}): Promise<void> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Control call ${baseUrl}${path} failed with ${response.status}`);
  }
}

async function getLlmCallCount(): Promise<number> {
  const response = await fetch(`${TEST_LLM_URL}/control/stats`);
  const json = (await response.json()) as { callCount: number };
  return json.callCount;
}

describe('CompetitorPulse Pipeline Integration Suite', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let sourceProc: ChildProcess;
  let llmProc: ChildProcess;

  const repoRoot = resolve(__dirname, '..', '..');

  beforeAll(async () => {
    sourceProc = spawn(
      process.execPath,
      [resolve(repoRoot, 'files/listing-source/listing-source-server.mjs')],
      {
        env: { ...process.env, PORT: String(TEST_SOURCE_PORT), SEED: '42' },
        stdio: 'ignore',
      },
    );

    llmProc = spawn(
      'python3',
      [resolve(repoRoot, 'files/mock-llm/mock-llm-server.py')],
      {
        env: { ...process.env, PORT: String(TEST_LLM_PORT) },
        stdio: 'ignore',
      },
    );

    await Promise.all([
      waitForHealth(`${TEST_SOURCE_URL}/health`),
      waitForHealth(`${TEST_LLM_URL}/health`),
    ]);

    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL =
      process.env.DATABASE_URL ??
      'postgresql://competitor_pulse:competitor_pulse@localhost:5432/competitor_pulse?schema=public';
    process.env.REDIS_HOST = process.env.REDIS_HOST ?? 'localhost';
    process.env.REDIS_PORT = process.env.REDIS_PORT ?? '6379';
    process.env.LISTING_SOURCE_BASE_URL = TEST_SOURCE_URL;
    process.env.LISTING_SOURCE_TIMEOUT_MS = '1500';
    process.env.POLL_SCHEDULER_ENABLED = 'false';
    process.env.POLL_INTERVAL_SECONDS = '60';
    process.env.RATE_LIMIT_RPS = '10';
    process.env.LLM_PROVIDER = 'mock';
    process.env.MOCK_LLM_BASE_URL = `${TEST_LLM_URL}/v1`;
    delete process.env.LLM_BASE_URL;
    process.env.LLM_API_KEY = 'test-key';
    process.env.LLM_MODEL = 'mock-llm';
    process.env.LLM_TIMEOUT_MS = '1200';
    process.env.LLM_DAILY_CAP = '100';
    process.env.LLM_CB_VOLUME_THRESHOLD = '20';

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    const config = app.get(AppConfigService);
    configureNestApp(app, config);
    await app.init();

    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    const pollQ = app.get<Queue>(getQueueToken(QUEUE_NAMES.POLL_COMPETITOR));
    const sumQ = app.get<Queue>(getQueueToken(QUEUE_NAMES.SUMMARIZE_SNAPSHOT));

    const drainAndCleanQueue = async (queue: Queue): Promise<void> => {
      await queue.drain(true);
      const leftover = await queue.getJobs(['delayed', 'waiting', 'prioritized']);
      await Promise.all(leftover.map((job) => job.remove().catch(() => undefined)));
    };

    await drainAndCleanQueue(pollQ);
    await drainAndCleanQueue(sumQ);
    await waitUntil(
      'poll and summary queues idle',
      async () => {
        const [pollActive, sumActive] = await Promise.all([
          pollQ.getActiveCount(),
          sumQ.getActiveCount(),
        ]);
        if (pollActive > 0 || sumActive > 0) {
          return false;
        }
        const leftover = [
          ...(await pollQ.getJobs(['delayed', 'waiting', 'prioritized'])),
          ...(await sumQ.getJobs(['delayed', 'waiting', 'prioritized'])),
        ];
        if (leftover.length > 0) {
          await drainAndCleanQueue(pollQ);
          await drainAndCleanQueue(sumQ);
          return false;
        }
        return true;
      },
      10_000,
    );

    const redisClient = await pollQ.client;
    await redisClient.del(REDIS_KEYS.RATE_LIMIT_BUCKET, REDIS_KEYS.RATE_LIMIT_PAUSED_UNTIL);

    await prisma.pollSnapshot.deleteMany();
    await prisma.competitor.deleteMany();
    await prisma.listingVersion.deleteMany();
    await prisma.summaryCache.deleteMany();
    await prisma.dailyLlmUsage.deleteMany();

    await postControl(TEST_SOURCE_URL, '/control/reset');
    await postControl(TEST_SOURCE_URL, '/control/configure', {
      versionIntervalSeconds: 0,
      latencyMinMs: 10,
      latencyMaxMs: 30,
      slowRate: 0,
      errorRate: 0,
      timeoutRate: 0,
      partialRate: 0,
      noise: true,
      formatVariants: true,
      rateLimitPerSecond: 20,
    });
    await postControl(TEST_LLM_URL, '/control/reset');
  });

  afterAll(async () => {
    if (app) {
      const pollQ = app.get<Queue>(getQueueToken(QUEUE_NAMES.POLL_COMPETITOR));
      const sumQ = app.get<Queue>(getQueueToken(QUEUE_NAMES.SUMMARIZE_SNAPSHOT));
      await pollQ.drain(true).catch(() => undefined);
      await sumQ.drain(true).catch(() => undefined);
      await app.close();
    }
    const stopChild = (proc?: ChildProcess): Promise<void> =>
      new Promise((res) => {
        if (!proc || proc.killed || proc.exitCode !== null) {
          res();
          return;
        }
        proc.once('exit', () => res());
        proc.kill('SIGTERM');
        setTimeout(() => {
          proc.kill('SIGKILL');
          res();
        }, 1_000).unref();
      });
    await Promise.all([stopChild(sourceProc), stopChild(llmProc)]);
  });

  async function triggerPollAndWaitForCount(
    competitorId: string,
    expectedCount: number,
  ): Promise<Array<Record<string, unknown>>> {
    await request(app.getHttpServer())
      .post(`/api/competitors/${competitorId}/poll`)
      .expect(202);

    return waitUntil(`${competitorId} snapshot count >= ${expectedCount}`, async () => {
      const res = await request(app.getHttpServer())
        .get(`/api/competitors/${competitorId}/snapshots`)
        .expect(200);
      const body = res.body as Array<Record<string, unknown>>;
      return body.length >= expectedCount ? body : null;
    });
  }

  it('enforces the REST API contract, validation, soft delete, and health endpoint', async () => {
    await request(app.getHttpServer())
      .post('/api/competitors')
      .send({ id: 'invalid id with spaces!' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/competitors')
      .send({ id: 'acme-crm' })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/competitors')
      .send({ id: 'acme-crm' })
      .expect(409);

    const initialSnapshots = await waitUntil('initial acme-crm snapshot', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/competitors/acme-crm/snapshots')
        .expect(200);
      return (res.body as unknown[]).length >= 1 ? (res.body as Array<Record<string, unknown>>) : null;
    });

    expect(initialSnapshots[0]).toEqual(
      expect.objectContaining({
        title: 'Acme CRM',
        price: '$39/mo',
        changed: false,
        summary: null,
        summaryStatus: 'INITIAL_SNAPSHOT',
      }),
    );

    const health = await request(app.getHttpServer()).get('/api/health').expect(200);
    expect(health.body).toEqual(
      expect.objectContaining({
        ok: true,
        db: true,
        redis: true,
        llmCircuitState: 'CLOSED',
      }),
    );

    await request(app.getHttpServer()).delete('/api/competitors/acme-crm').expect(204);
    await request(app.getHttpServer()).delete('/api/competitors/acme-crm').expect(404);
    await request(app.getHttpServer()).get('/api/competitors/acme-crm/snapshots').expect(404);

    // Re-tracking starts a fresh session (tracked_at) without leaking pre-deletion snapshots,
    // while retaining historical audit rows in PostgreSQL
    await request(app.getHttpServer())
      .post('/api/competitors')
      .send({ id: 'acme-crm' })
      .expect(201);

    const restoredSnapshots = await waitUntil('restored acme-crm fresh baseline', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/competitors/acme-crm/snapshots')
        .expect(200);
      return (res.body as unknown[]).length >= 1 ? (res.body as Array<Record<string, unknown>>) : null;
    });

    expect(restoredSnapshots).toHaveLength(1);
    expect(restoredSnapshots[0]?.['summaryStatus']).toBe('INITIAL_SNAPSHOT');
    expect(restoredSnapshots[0]?.['changed']).toBe(false);
    expect(await prisma.pollSnapshot.count({ where: { competitorId: 'acme-crm' } })).toBeGreaterThanOrEqual(2);
  });

  it('ignores format variants and noise fields with zero LLM calls and deduplicated listing versions', async () => {
    await request(app.getHttpServer())
      .post('/api/competitors')
      .send({ id: 'lumen-docs' })
      .expect(201);

    await waitUntil('initial lumen-docs poll', async () => {
      const res = await request(app.getHttpServer()).get('/api/competitors/lumen-docs/snapshots');
      return (res.body as unknown[]).length >= 1 ? res.body : null;
    });

    for (let i = 2; i <= 4; i += 1) {
      await triggerPollAndWaitForCount('lumen-docs', i);
    }

    const snapshotsRes = await request(app.getHttpServer())
      .get('/api/competitors/lumen-docs/snapshots')
      .expect(200);
    const snapshots = snapshotsRes.body as Array<Record<string, unknown>>;

    expect(snapshots).toHaveLength(4);
    expect(snapshots[0]?.['summaryStatus']).toBe('NO_CHANGE');
    expect(snapshots[3]?.['summaryStatus']).toBe('INITIAL_SNAPSHOT');
    expect(snapshots.every((s) => s['changed'] === false)).toBe(true);
    expect(await getLlmCallCount()).toBe(0);
    expect(await prisma.listingVersion.count()).toBe(1);
  });

  it('detects genuine changes, generates AI summaries, flags 24h changes, and handles partial/5xx/timeout polls safely', async () => {
    await request(app.getHttpServer())
      .post('/api/competitors')
      .send({ id: 'acme-crm' })
      .expect(201);

    await waitUntil('initial acme-crm baseline', async () => {
      const res = await request(app.getHttpServer()).get('/api/competitors/acme-crm/snapshots');
      return (res.body as unknown[]).length >= 1 ? res.body : null;
    });

    // Advance to v2 ($39 -> $29)
    await postControl(TEST_SOURCE_URL, '/control/advance', { id: 'acme-crm', steps: 2 });
    await triggerPollAndWaitForCount('acme-crm', 2);

    const afterPriceDrop = await waitUntil('summary ready for acme-crm', async () => {
      const res = await request(app.getHttpServer()).get('/api/competitors/acme-crm/snapshots');
      const latest = (res.body as Array<Record<string, unknown>>)[0];
      return latest?.['summaryStatus'] === 'READY' ? latest : null;
    });

    expect(afterPriceDrop['changed']).toBe(true);
    expect(afterPriceDrop['price']).toBe('$29/mo');
    expect(String(afterPriceDrop['summary'])).toContain('$39/mo to $29/mo');
    expect(await getLlmCallCount()).toBe(1);

    const listRes = await request(app.getHttpServer()).get('/api/competitors').expect(200);
    expect((listRes.body as Array<Record<string, unknown>>)[0]?.['changedInLast24h']).toBe(true);

    // Inject partial/damaged response
    await postControl(TEST_SOURCE_URL, '/control/configure', { partialNext: 1 });
    const afterPartial = await triggerPollAndWaitForCount('acme-crm', 3);
    expect(afterPartial[0]?.['pollStatus']).toBe('INCOMPLETE');
    expect(afterPartial[0]?.['changed']).toBe(false);
    expect(afterPartial[0]?.['summaryStatus']).toBe('INCOMPLETE_LISTING');

    // Inject 5xx response
    await postControl(TEST_SOURCE_URL, '/control/configure', { failNext: 1 });
    const after5xx = await triggerPollAndWaitForCount('acme-crm', 4);
    expect(after5xx[0]?.['pollStatus']).toBe('ERROR');
    expect(after5xx[0]?.['summaryStatus']).toBe('POLL_FAILED');

    // Inject timeout response
    await postControl(TEST_SOURCE_URL, '/control/configure', { timeoutNext: 1, timeoutMs: 3000 });
    const afterTimeout = await triggerPollAndWaitForCount('acme-crm', 5);
    expect(afterTimeout[0]?.['pollStatus']).toBe('TIMEOUT');
    expect(afterTimeout[0]?.['summaryStatus']).toBe('POLL_FAILED');

    // Subsequent clean poll still matches preserved $29/mo baseline -> NO_CHANGE, 0 new LLM calls
    const afterRecovery = await triggerPollAndWaitForCount('acme-crm', 6);
    expect(afterRecovery[0]?.['pollStatus']).toBe('OK');
    expect(afterRecovery[0]?.['changed']).toBe(false);
    expect(afterRecovery[0]?.['summaryStatus']).toBe('NO_CHANGE');
    expect(await getLlmCallCount()).toBe(1);

    // Soft-delete and re-track starts a clean session (tracked_at) without leaking pre-deletion changes
    await request(app.getHttpServer()).delete('/api/competitors/acme-crm').expect(204);
    const restored = await request(app.getHttpServer())
      .post('/api/competitors')
      .send({ id: 'acme-crm' })
      .expect(201);
    expect((restored.body as Record<string, unknown>)['changedInLast24h']).toBe(false);
    expect((restored.body as Record<string, unknown>)['lastPolledAt']).toBeNull();

    const freshSnaps = await waitUntil('fresh baseline after restore', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/competitors/acme-crm/snapshots')
        .expect(200);
      return (res.body as unknown[]).length >= 1 ? (res.body as Array<Record<string, unknown>>) : null;
    });
    expect(freshSnaps).toHaveLength(1);
    expect(freshSnaps[0]?.['summaryStatus']).toBe('INITIAL_SNAPSHOT');
    expect(freshSnaps[0]?.['changed']).toBe(false);
    expect(await prisma.pollSnapshot.count({ where: { competitorId: 'acme-crm' } })).toBe(7);

    const listAfterRestore = await request(app.getHttpServer()).get('/api/competitors').expect(200);
    expect((listAfterRestore.body as Array<Record<string, unknown>>)[0]?.['changedInLast24h']).toBe(
      false,
    );
  });

  it('handles delisting (404), relisting without change, unknown IDs, and A/B flapping suppression', async () => {
    // Unknown ID returns 201 and records NOT_FOUND cleanly
    await request(app.getHttpServer())
      .post('/api/competitors')
      .send({ id: 'unknown-vendor-xyz' })
      .expect(201);

    const unknownSnaps = await waitUntil('unknown-vendor-xyz poll', async () => {
      const res = await request(app.getHttpServer()).get(
        '/api/competitors/unknown-vendor-xyz/snapshots',
      );
      return (res.body as unknown[]).length >= 1 ? (res.body as Array<Record<string, unknown>>) : null;
    });
    expect(unknownSnaps[0]?.['pollStatus']).toBe('NOT_FOUND');
    expect(unknownSnaps[0]?.['summaryStatus']).toBe('NOT_FOUND');
    expect(unknownSnaps[0]?.['changed']).toBe(false);

    // FerryPay delisting & relisting
    await request(app.getHttpServer())
      .post('/api/competitors')
      .send({ id: 'ferry-pay' })
      .expect(201);
    await waitUntil('ferry-pay initial baseline', async () => {
      const res = await request(app.getHttpServer()).get('/api/competitors/ferry-pay/snapshots');
      return (res.body as unknown[]).length >= 1 ? res.body : null;
    });

    await postControl(TEST_SOURCE_URL, '/control/advance', { id: 'ferry-pay', steps: 2 });
    const delisted1 = await triggerPollAndWaitForCount('ferry-pay', 2);
    expect(delisted1[0]?.['pollStatus']).toBe('NOT_FOUND');
    expect(delisted1[0]?.['changed']).toBe(true);
    expect(delisted1[0]?.['summaryStatus']).toBe('DELISTED');

    const delisted2 = await triggerPollAndWaitForCount('ferry-pay', 3);
    expect(delisted2[0]?.['changed']).toBe(false);
    expect(delisted2[0]?.['summaryStatus']).toBe('DELISTED');

    // Relisted at v4 with identical content ($49/mo) -> symmetric RELISTED event, 0 LLM calls
    await postControl(TEST_SOURCE_URL, '/control/advance', { id: 'ferry-pay', steps: 2 });
    const relisted = await triggerPollAndWaitForCount('ferry-pay', 4);
    expect(relisted[0]?.['pollStatus']).toBe('OK');
    expect(relisted[0]?.['changed']).toBe(true);
    expect(relisted[0]?.['changeTypes']).toEqual(['RELISTED']);
    expect(relisted[0]?.['summaryStatus']).toBe('RELISTED_UNCHANGED');
    expect(await getLlmCallCount()).toBe(0);

    // North Analytics true oscillation flapping suppression
    await request(app.getHttpServer())
      .post('/api/competitors')
      .send({ id: 'north-analytics' })
      .expect(201);
    await waitUntil('north-analytics v0', async () => {
      const res = await request(app.getHttpServer()).get(
        '/api/competitors/north-analytics/snapshots',
      );
      return (res.body as unknown[]).length >= 1 ? res.body : null;
    });

    // v0 -> v1 (A -> B: first tagline shift -> calls LLM #1)
    await postControl(TEST_SOURCE_URL, '/control/advance', { id: 'north-analytics', steps: 1 });
    await triggerPollAndWaitForCount('north-analytics', 2);
    await waitUntil('north-analytics v1 summary ready', async () => {
      const res = await request(app.getHttpServer()).get(
        '/api/competitors/north-analytics/snapshots',
      );
      return (res.body as Array<Record<string, unknown>>)[0]?.['summaryStatus'] === 'READY'
        ? true
        : false;
    });
    expect(await getLlmCallCount()).toBe(1);

    // Poll v1 six unchanged times — consecutive NO_CHANGE polls do not count as transitions
    for (let count = 3; count <= 8; count += 1) {
      await triggerPollAndWaitForCount('north-analytics', count);
    }
    expect(await getLlmCallCount()).toBe(1);

    // v1 -> v2 (B -> A: single legitimate rollback -> ALLOWED once, calls LLM #2)
    await postControl(TEST_SOURCE_URL, '/control/advance', { id: 'north-analytics', steps: 1 });
    await triggerPollAndWaitForCount('north-analytics', 9);
    await waitUntil('north-analytics v2 rollback summary ready', async () => {
      const res = await request(app.getHttpServer()).get(
        '/api/competitors/north-analytics/snapshots',
      );
      return (res.body as Array<Record<string, unknown>>)[0]?.['summaryStatus'] === 'READY'
        ? true
        : false;
    });
    expect(await getLlmCallCount()).toBe(2);

    // v2 -> v3 (A -> B: true oscillation with >= 2 transitions in 24h -> FLAPPING_SUPPRESSED, 0 new LLM calls)
    await postControl(TEST_SOURCE_URL, '/control/advance', { id: 'north-analytics', steps: 1 });
    const flap1 = await triggerPollAndWaitForCount('north-analytics', 10);
    expect(flap1[0]?.['changed']).toBe(false);
    expect(flap1[0]?.['summaryStatus']).toBe('FLAPPING_SUPPRESSED');
    expect(await getLlmCallCount()).toBe(2);

    // v3 -> v4 (B -> A -> FLAPPING_SUPPRESSED, 0 new LLM calls)
    await postControl(TEST_SOURCE_URL, '/control/advance', { id: 'north-analytics', steps: 1 });
    const flap2 = await triggerPollAndWaitForCount('north-analytics', 11);
    expect(flap2[0]?.['changed']).toBe(false);
    expect(flap2[0]?.['summaryStatus']).toBe('FLAPPING_SUPPRESSED');
    expect(await getLlmCallCount()).toBe(2);

    // v4 -> v5 (A -> B -> FLAPPING_SUPPRESSED, 0 new LLM calls)
    await postControl(TEST_SOURCE_URL, '/control/advance', { id: 'north-analytics', steps: 1 });
    const flap3 = await triggerPollAndWaitForCount('north-analytics', 12);
    expect(flap3[0]?.['changed']).toBe(false);
    expect(flap3[0]?.['summaryStatus']).toBe('FLAPPING_SUPPRESSED');
    expect(await getLlmCallCount()).toBe(2);

    // v5 -> v6 (B -> C: brand-new session replay feature -> genuine change, calls LLM #3!)
    await postControl(TEST_SOURCE_URL, '/control/advance', { id: 'north-analytics', steps: 1 });
    await triggerPollAndWaitForCount('north-analytics', 13);
    await waitUntil('north-analytics v6 summary ready', async () => {
      const res = await request(app.getHttpServer()).get(
        '/api/competitors/north-analytics/snapshots',
      );
      return (res.body as Array<Record<string, unknown>>)[0]?.['summaryStatus'] === 'READY'
        ? true
        : false;
    });
    expect(await getLlmCallCount()).toBe(3);
  });

  it('survives LLM failures, slow LLM timeouts, daily cap exhaustion, and upstream 429 rate limits without losing snapshots', async () => {
    await request(app.getHttpServer())
      .post('/api/competitors')
      .send({ id: 'orbit-hr' })
      .expect(201);
    await waitUntil('orbit-hr baseline', async () => {
      const res = await request(app.getHttpServer()).get('/api/competitors/orbit-hr/snapshots');
      return (res.body as unknown[]).length >= 1 ? res.body : null;
    });

    // 1. Inject 3 consecutive LLM 500s -> exhausts retries, snapshot preserved as FAILED
    await postControl(TEST_LLM_URL, '/control/configure', { failNext: 3 });
    await postControl(TEST_SOURCE_URL, '/control/advance', { id: 'orbit-hr', steps: 2 });
    await triggerPollAndWaitForCount('orbit-hr', 2);

    const failedSnapshot = await waitUntil('orbit-hr failed summary', async () => {
      const res = await request(app.getHttpServer()).get('/api/competitors/orbit-hr/snapshots');
      const latest = (res.body as Array<Record<string, unknown>>)[0];
      return latest?.['summaryStatus'] === 'FAILED' ? latest : null;
    });
    expect(failedSnapshot['changed']).toBe(true);
    expect(failedSnapshot['summary']).toBeNull();

    // Retry summary now that mock-llm recovered -> READY
    await request(app.getHttpServer())
      .post(`/api/snapshots/${String(failedSnapshot['id'])}/retry-summary`)
      .expect(202);

    await waitUntil('orbit-hr retried summary READY', async () => {
      const res = await request(app.getHttpServer()).get('/api/competitors/orbit-hr/snapshots');
      const latest = (res.body as Array<Record<string, unknown>>)[0];
      return latest?.['summaryStatus'] === 'READY' ? latest : null;
    });

    // 2. Inject slow LLM (4000ms > 1200ms timeout) -> times out cleanly without blocking polling
    await postControl(TEST_LLM_URL, '/control/configure', { latencyMs: 4000 });
    await postControl(TEST_SOURCE_URL, '/control/advance', { id: 'orbit-hr', steps: 1 });
    await triggerPollAndWaitForCount('orbit-hr', 3);

    // Poll another competitor concurrently while slow LLM is timing out
    await request(app.getHttpServer())
      .post('/api/competitors')
      .send({ id: 'lumen-docs' })
      .expect(201);
    const pollStartedAt = Date.now();
    await waitUntil('lumen-docs poll not blocked by slow LLM', async () => {
      const res = await request(app.getHttpServer()).get('/api/competitors/lumen-docs/snapshots');
      return (res.body as unknown[]).length >= 1 ? res.body : null;
    });
    expect(Date.now() - pollStartedAt).toBeLessThan(5_000);

    await waitUntil('orbit-hr timed-out summary FAILED', async () => {
      const res = await request(app.getHttpServer()).get('/api/competitors/orbit-hr/snapshots');
      const latest = (res.body as Array<Record<string, unknown>>)[0];
      return latest?.['summaryStatus'] === 'FAILED' ? latest : null;
    });
    await postControl(TEST_LLM_URL, '/control/configure', { latencyMs: 0 });

    // 3. Hard daily LLM cap reached -> snapshot preserved with CAP_REACHED and 0 new LLM calls
    const countBeforeCap = await getLlmCallCount();
    await prisma.dailyLlmUsage.upsert({
      where: { usageDate: getUtcDateKey() },
      update: { usedCount: 100, dailyCap: 100 },
      create: { usageDate: getUtcDateKey(), usedCount: 100, dailyCap: 100 },
    });

    await postControl(TEST_SOURCE_URL, '/control/advance', { id: 'orbit-hr', steps: 3 });
    await triggerPollAndWaitForCount('orbit-hr', 4);

    const cappedSnapshot = await waitUntil('orbit-hr CAP_REACHED', async () => {
      const res = await request(app.getHttpServer()).get('/api/competitors/orbit-hr/snapshots');
      const latest = (res.body as Array<Record<string, unknown>>)[0];
      return latest?.['summaryStatus'] === 'CAP_REACHED' ? latest : null;
    });
    expect(cappedSnapshot['price']).toBe('Free');
    expect(cappedSnapshot['changed']).toBe(true);
    expect(cappedSnapshot['summary']).toBeNull();
    expect(await getLlmCallCount()).toBe(countBeforeCap);

    // 4. Upstream 429 rate limit handling (rateLimitPerSecond: 2)
    await postControl(TEST_SOURCE_URL, '/control/configure', { rateLimitPerSecond: 2 });
    const redisInfra = app.get<RedisInfraPort>(DI_TOKENS.REDIS_INFRA);
    expect(await redisInfra.checkConnection()).toBe(true);

    // Also verify concurrent POST /api/competitors for same new ID returns 201 + 409 (zero 500s)
    const [createA, createB] = await Promise.all([
      request(app.getHttpServer()).post('/api/competitors').send({ id: 'concurrent-race-id' }),
      request(app.getHttpServer()).post('/api/competitors').send({ id: 'concurrent-race-id' }),
    ]);
    expect([createA.status, createB.status].sort()).toEqual([201, 409]);

    await Promise.all([
      request(app.getHttpServer()).post('/api/competitors/lumen-docs/poll').expect(202),
      request(app.getHttpServer()).post('/api/competitors/lumen-docs/poll').expect(202),
      request(app.getHttpServer()).post('/api/competitors/lumen-docs/poll').expect(202),
      request(app.getHttpServer()).post('/api/competitors/lumen-docs/poll').expect(202),
    ]);

    const rateLimitedSnaps = await waitUntil('all 4 rate-limited polls complete', async () => {
      const res = await request(app.getHttpServer()).get('/api/competitors/lumen-docs/snapshots');
      return (res.body as unknown[]).length >= 5 ? (res.body as Array<Record<string, unknown>>) : null;
    });
    expect(rateLimitedSnaps.slice(0, 4).every((s) => s['pollStatus'] === 'OK')).toBe(true);
  });
});
