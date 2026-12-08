import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiClient, buildRequestHeaders, performRequest } from './client';
import { CompetitorItem, HealthStatus, SnapshotItem } from '../types';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_ACCEPTED = 202;
const HTTP_NO_CONTENT = 204;
const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_BAD_GATEWAY = 502;

function createJsonResponse(body: unknown, status = HTTP_OK): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeCompetitor(overrides: Partial<CompetitorItem> = {}): CompetitorItem {
  return {
    id: 'acme-crm',
    createdAt: '2026-12-07T10:00:00.000Z',
    lastPolledAt: '2026-12-07T10:01:00.000Z',
    lastPollStatus: 'OK',
    changedInLast24h: true,
    lastChangedAt: '2026-12-07T10:01:00.000Z',
    latestTitle: 'Acme CRM',
    latestPrice: '$29/mo',
    isCurrentlyDelisted: false,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<SnapshotItem> = {}): SnapshotItem {
  return {
    id: 'snap-1',
    fetchedAt: '2026-12-07T10:01:00.000Z',
    pollStatus: 'OK',
    title: 'Acme CRM',
    tagline: 'Simple CRM',
    price: '$29/mo',
    description: 'Track leads & deals.',
    changed: true,
    changeTypes: ['PRICE'],
    summary: 'Price dropped from $39/mo to $29/mo.',
    summaryStatus: 'READY',
    summaryReason: null,
    errorMessage: null,
    httpStatus: HTTP_OK,
    latencyMs: 95,
    ...overrides,
  };
}

function makeHealth(overrides: Partial<HealthStatus> = {}): HealthStatus {
  return {
    ok: true,
    db: true,
    redis: true,
    pollIntervalSeconds: 30,
    rateLimitRps: 4.5,
    llmProvider: 'mock',
    llmModel: 'mock-llm',
    llmCircuitState: 'CLOSED',
    llmUsage: {
      date: '2026-12-07',
      used: 3,
      cap: 2000,
    },
    ...overrides,
  };
}

describe('buildRequestHeaders & performRequest header merging', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sets accept and omits content-type when body is absent', () => {
    const headers = buildRequestHeaders({ method: 'GET' });
    expect(headers.get('accept')).toBe('application/json');
    expect(headers.has('content-type')).toBe(false);
  });

  it('merges custom headers without clobbering default accept or content-type', () => {
    const fromRecord = buildRequestHeaders({
      method: 'POST',
      body: JSON.stringify({ id: 'acme-crm' }),
      headers: { 'x-request-id': 'req-123' },
    });
    expect(fromRecord.get('accept')).toBe('application/json');
    expect(fromRecord.get('content-type')).toBe('application/json');
    expect(fromRecord.get('x-request-id')).toBe('req-123');

    const fromHeadersInstance = buildRequestHeaders({
      method: 'POST',
      body: '{}',
      headers: new Headers({ 'x-trace': 'trace-abc' }),
    });
    expect(fromHeadersInstance.get('accept')).toBe('application/json');
    expect(fromHeadersInstance.get('content-type')).toBe('application/json');
    expect(fromHeadersInstance.get('x-trace')).toBe('trace-abc');

    const fromTuples = buildRequestHeaders({
      headers: [['x-custom', 'value-1']],
    });
    expect(fromTuples.get('accept')).toBe('application/json');
    expect(fromTuples.has('content-type')).toBe(false);
    expect(fromTuples.get('x-custom')).toBe('value-1');
  });

  it('allows caller headers to explicitly override default headers via performRequest', async () => {
    fetchMock.mockResolvedValueOnce(createJsonResponse({ ok: true }));

    await performRequest('/health', {
      method: 'POST',
      body: '{}',
      headers: {
        accept: 'application/vnd.custom+json',
        'x-correlation-id': 'corr-42',
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/health');
    const sentHeaders = new Headers(init?.headers);
    expect(sentHeaders.get('accept')).toBe('application/vnd.custom+json');
    expect(sentHeaders.get('content-type')).toBe('application/json');
    expect(sentHeaders.get('x-correlation-id')).toBe('corr-42');
  });
});

describe('apiClient requests & responses', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('omits content-type on GET listCompetitors and forwards AbortSignal', async () => {
    const items = [makeCompetitor()];
    fetchMock.mockResolvedValueOnce(createJsonResponse(items));
    const controller = new AbortController();

    const result = await apiClient.listCompetitors(controller.signal);

    expect(result).toEqual(items);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/competitors');
    expect(init?.signal).toBe(controller.signal);
    const sentHeaders = new Headers(init?.headers);
    expect(sentHeaders.get('accept')).toBe('application/json');
    expect(sentHeaders.has('content-type')).toBe(false);
  });

  it('sends JSON content-type and body on POST addCompetitor', async () => {
    const created = makeCompetitor();
    fetchMock.mockResolvedValueOnce(createJsonResponse(created, HTTP_CREATED));

    const result = await apiClient.addCompetitor('acme-crm');

    expect(result).toEqual(created);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/competitors');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ id: 'acme-crm' }));
    const sentHeaders = new Headers(init?.headers);
    expect(sentHeaders.get('accept')).toBe('application/json');
    expect(sentHeaders.get('content-type')).toBe('application/json');
  });

  it('omits content-type on DELETE removeCompetitor and handles 204 No Content cleanly', async () => {
    const response = new Response(null, { status: HTTP_NO_CONTENT });
    const jsonSpy = vi.spyOn(response, 'json');
    fetchMock.mockResolvedValueOnce(response);

    await expect(apiClient.removeCompetitor('acme/crm')).resolves.toBeUndefined();

    expect(jsonSpy).not.toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/competitors/acme%2Fcrm');
    expect(init?.method).toBe('DELETE');
    const sentHeaders = new Headers(init?.headers);
    expect(sentHeaders.get('accept')).toBe('application/json');
    expect(sentHeaders.has('content-type')).toBe(false);
  });

  it('validates queued responses on triggerPoll and retrySummary without content-type', async () => {
    fetchMock
      .mockResolvedValueOnce(
        createJsonResponse({ queued: true, competitorId: 'acme-crm' }, HTTP_ACCEPTED),
      )
      .mockResolvedValueOnce(
        createJsonResponse({ queued: true, snapshotId: 'snap-42' }, HTTP_ACCEPTED),
      );

    const pollResult = await apiClient.triggerPoll('acme-crm');
    const retryResult = await apiClient.retrySummary('snap-42');

    expect(pollResult).toEqual({ queued: true, competitorId: 'acme-crm' });
    expect(retryResult).toEqual({ queued: true, snapshotId: 'snap-42' });

    const [, pollInit] = fetchMock.mock.calls[0] ?? [];
    const [, retryInit] = fetchMock.mock.calls[1] ?? [];
    expect(new Headers(pollInit?.headers).has('content-type')).toBe(false);
    expect(new Headers(retryInit?.headers).has('content-type')).toBe(false);
  });

  it('loads snapshots and health payloads cleanly', async () => {
    const snapshots = [makeSnapshot()];
    const health = makeHealth();
    fetchMock
      .mockResolvedValueOnce(createJsonResponse(snapshots))
      .mockResolvedValueOnce(createJsonResponse(health));

    await expect(apiClient.getSnapshots('acme-crm')).resolves.toEqual(snapshots);
    await expect(apiClient.getHealth()).resolves.toEqual(health);
  });
});

describe('apiClient error parsing', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('falls back to status text when error body has empty message array', async () => {
    fetchMock.mockResolvedValueOnce(createJsonResponse({ message: [] }, HTTP_BAD_REQUEST));

    await expect(apiClient.addCompetitor('bad')).rejects.toMatchObject({
      name: 'ApiError',
      status: HTTP_BAD_REQUEST,
      message: `Request failed with status ${HTTP_BAD_REQUEST}`,
    });
  });

  it('falls back to status text when error message array has only blank items', async () => {
    fetchMock.mockResolvedValueOnce(
      createJsonResponse({ message: ['   ', ''] }, HTTP_UNPROCESSABLE),
    );

    await expect(apiClient.addCompetitor('bad')).rejects.toMatchObject({
      name: 'ApiError',
      status: HTTP_UNPROCESSABLE,
      message: `Request failed with status ${HTTP_UNPROCESSABLE}`,
    });
  });

  it('joins non-empty array error messages with commas', async () => {
    fetchMock.mockResolvedValueOnce(
      createJsonResponse(
        { message: ['  id must be lowercase ', '', 'id is too short'] },
        HTTP_BAD_REQUEST,
      ),
    );

    const err = await apiClient.addCompetitor('BAD').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(HTTP_BAD_REQUEST);
    expect((err as ApiError).message).toBe('id must be lowercase, id is too short');
  });

  it('trims string error messages from JSON error responses', async () => {
    fetchMock.mockResolvedValueOnce(
      createJsonResponse({ message: '  Competitor already tracked  ' }, HTTP_CONFLICT),
    );

    await expect(apiClient.addCompetitor('acme-crm')).rejects.toMatchObject({
      name: 'ApiError',
      status: HTTP_CONFLICT,
      message: 'Competitor already tracked',
    });
  });

  it('falls back gracefully on non-JSON error responses', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('<html><body>502 Bad Gateway</body></html>', {
        status: HTTP_BAD_GATEWAY,
        headers: { 'content-type': 'text/html' },
      }),
    );

    await expect(apiClient.listCompetitors()).rejects.toMatchObject({
      name: 'ApiError',
      status: HTTP_BAD_GATEWAY,
      message: `Request failed with status ${HTTP_BAD_GATEWAY}`,
    });
  });
});

describe('apiClient runtime schema validation', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects null payloads across endpoints', async () => {
    fetchMock
      .mockResolvedValueOnce(createJsonResponse(null))
      .mockResolvedValueOnce(createJsonResponse(null, HTTP_CREATED))
      .mockResolvedValueOnce(createJsonResponse(null))
      .mockResolvedValueOnce(createJsonResponse(null))
      .mockResolvedValueOnce(createJsonResponse(null, HTTP_ACCEPTED));

    await expect(apiClient.listCompetitors()).rejects.toThrow(/Expected an array of competitors/i);
    await expect(apiClient.addCompetitor('acme-crm')).rejects.toThrow(
      /Unexpected competitor response shape/i,
    );
    await expect(apiClient.getSnapshots('acme-crm')).rejects.toThrow(
      /Expected an array of snapshots/i,
    );
    await expect(apiClient.getHealth()).rejects.toThrow(/Unexpected health response shape/i);
    await expect(apiClient.triggerPoll('acme-crm')).rejects.toThrow(
      /Unexpected queued action response shape/i,
    );
  });

  it('rejects competitor and snapshot items missing required fields like id', async () => {
    fetchMock
      .mockResolvedValueOnce(createJsonResponse([{ latestTitle: 'Acme CRM' }]))
      .mockResolvedValueOnce(createJsonResponse({ latestTitle: 'Acme CRM' }, HTTP_CREATED))
      .mockResolvedValueOnce(
        createJsonResponse([
          { fetchedAt: '2026-12-07T10:00:00.000Z', changed: false, changeTypes: [] },
        ]),
      )
      .mockResolvedValueOnce(
        createJsonResponse([
          { id: 'snap-1', fetchedAt: '2026-12-07T10:00:00.000Z', changed: 'yes', changeTypes: [] },
        ]),
      );

    await expect(apiClient.listCompetitors()).rejects.toThrow(
      /Unexpected competitor response shape/i,
    );
    await expect(apiClient.addCompetitor('acme-crm')).rejects.toThrow(
      /Unexpected competitor response shape/i,
    );
    await expect(apiClient.getSnapshots('acme-crm')).rejects.toThrow(
      /Unexpected snapshot response shape/i,
    );
    await expect(apiClient.getSnapshots('acme-crm')).rejects.toThrow(
      /Unexpected snapshot response shape/i,
    );
  });

  it('rejects health payloads missing llmUsage or containing invalid numeric counts', async () => {
    fetchMock
      .mockResolvedValueOnce(createJsonResponse({ ok: true, db: true, redis: true }))
      .mockResolvedValueOnce(
        createJsonResponse({
          ok: true,
          llmUsage: { date: '2026-12-07', used: '3', cap: 2000 },
        }),
      );

    await expect(apiClient.getHealth()).rejects.toThrow(/Unexpected health response shape/i);
    await expect(apiClient.getHealth()).rejects.toThrow(/Unexpected health response shape/i);
  });

  it('rejects malformed queued action responses', async () => {
    fetchMock
      .mockResolvedValueOnce(
        createJsonResponse({ queued: false, competitorId: 'acme-crm' }, HTTP_ACCEPTED),
      )
      .mockResolvedValueOnce(createJsonResponse({ queued: true }, HTTP_ACCEPTED));

    await expect(apiClient.triggerPoll('acme-crm')).rejects.toThrow(
      /Unexpected queued action response shape/i,
    );
    await expect(apiClient.retrySummary('snap-1')).rejects.toThrow(
      /Unexpected queued action response shape/i,
    );
  });
});
