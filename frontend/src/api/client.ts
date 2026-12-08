import { UI_CONSTANTS } from '../constants';
import { CompetitorItem, HealthStatus, SnapshotItem } from '../types';

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertCompetitorItem(value: unknown): CompetitorItem {
  if (!isPlainRecord(value) || typeof value['id'] !== 'string') {
    throw new Error('Unexpected competitor response shape from server.');
  }
  return value as unknown as CompetitorItem;
}

function assertSnapshotItem(value: unknown): SnapshotItem {
  if (
    !isPlainRecord(value) ||
    typeof value['id'] !== 'string' ||
    typeof value['fetchedAt'] !== 'string' ||
    typeof value['changed'] !== 'boolean' ||
    !Array.isArray(value['changeTypes'])
  ) {
    throw new Error('Unexpected snapshot response shape from server.');
  }
  return value as unknown as SnapshotItem;
}

function parseCompetitorList(raw: unknown): CompetitorItem[] {
  if (!Array.isArray(raw)) {
    throw new Error('Expected an array of competitors from server.');
  }
  return raw.map(assertCompetitorItem);
}

function parseSnapshotList(raw: unknown): SnapshotItem[] {
  if (!Array.isArray(raw)) {
    throw new Error('Expected an array of snapshots from server.');
  }
  return raw.map(assertSnapshotItem);
}

function parseHealthStatus(raw: unknown): HealthStatus {
  if (
    !isPlainRecord(raw) ||
    typeof raw['ok'] !== 'boolean' ||
    !isPlainRecord(raw['llmUsage']) ||
    typeof raw['llmUsage']['used'] !== 'number' ||
    typeof raw['llmUsage']['cap'] !== 'number'
  ) {
    throw new Error('Unexpected health response shape from server.');
  }
  return raw as unknown as HealthStatus;
}

function parseQueuedAction<K extends string>(
  raw: unknown,
  idKey: K,
): { queued: true } & Record<K, string> {
  if (!isPlainRecord(raw) || raw['queued'] !== true || typeof raw[idKey] !== 'string') {
    throw new Error('Unexpected queued action response shape from server.');
  }
  return raw as unknown as { queued: true } & Record<K, string>;
}

export function buildRequestHeaders(init?: RequestInit): Headers {
  const mergedHeaders = new Headers({
    accept: 'application/json',
  });

  if (init?.body !== undefined) {
    mergedHeaders.set('content-type', 'application/json');
  }

  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => {
      mergedHeaders.set(key, value);
    });
  }

  return mergedHeaders;
}

export async function performRequest(path: string, init?: RequestInit): Promise<Response> {
  const { headers: _headers, ...restInit } = init ?? {};
  const mergedHeaders = buildRequestHeaders(init);

  const response = await fetch(`${UI_CONSTANTS.API_BASE_PATH}${path}`, {
    ...restInit,
    headers: mergedHeaders,
  });

  if (!response.ok) {
    let message = `Request failed with status ${response.status}`;
    try {
      const errorBody: unknown = await response.json();
      if (isPlainRecord(errorBody)) {
        const maybeMessage = errorBody['message'];
        if (Array.isArray(maybeMessage)) {
          const joined = maybeMessage
            .map((entry) => String(entry).trim())
            .filter(Boolean)
            .join(', ');
          if (joined.length > 0) {
            message = joined;
          }
        } else if (typeof maybeMessage === 'string' && maybeMessage.trim().length > 0) {
          message = maybeMessage.trim();
        }
      }
    } catch {
      // Ignore non-JSON error bodies
    }
    throw new ApiError(message, response.status);
  }

  return response;
}

async function requestJson<T>(
  path: string,
  parser: (raw: unknown) => T,
  init?: RequestInit,
): Promise<T> {
  const response = await performRequest(path, init);
  const raw: unknown = await response.json();
  return parser(raw);
}

async function requestVoid(path: string, init?: RequestInit): Promise<void> {
  const response = await performRequest(path, init);
  if (response.status !== UI_CONSTANTS.HTTP_STATUS_NO_CONTENT) {
    await response.body?.cancel().catch(() => undefined);
  }
}

export const apiClient = {
  listCompetitors(signal?: AbortSignal): Promise<CompetitorItem[]> {
    return requestJson('/competitors', parseCompetitorList, { signal });
  },

  addCompetitor(id: string): Promise<CompetitorItem> {
    return requestJson('/competitors', assertCompetitorItem, {
      method: 'POST',
      body: JSON.stringify({ id }),
    });
  },

  removeCompetitor(id: string): Promise<void> {
    return requestVoid(`/competitors/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getSnapshots(competitorId: string, signal?: AbortSignal): Promise<SnapshotItem[]> {
    return requestJson(
      `/competitors/${encodeURIComponent(competitorId)}/snapshots`,
      parseSnapshotList,
      { signal },
    );
  },

  triggerPoll(competitorId: string): Promise<{ queued: true; competitorId: string }> {
    return requestJson(
      `/competitors/${encodeURIComponent(competitorId)}/poll`,
      (raw) => parseQueuedAction(raw, 'competitorId'),
      { method: 'POST' },
    );
  },

  retrySummary(snapshotId: string): Promise<{ queued: true; snapshotId: string }> {
    return requestJson(
      `/snapshots/${encodeURIComponent(snapshotId)}/retry-summary`,
      (raw) => parseQueuedAction(raw, 'snapshotId'),
      { method: 'POST' },
    );
  },

  getHealth(signal?: AbortSignal): Promise<HealthStatus> {
    return requestJson('/health', parseHealthStatus, { signal });
  },
};
