const FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:5173';
const LISTING_SOURCE_URL = process.env.LISTING_SOURCE_URL ?? 'http://localhost:4002';
const MOCK_LLM_URL = process.env.MOCK_LLM_URL ?? 'http://localhost:4001';

const POLL_WAIT_TIMEOUT_MS = 25_000;
const POLL_WAIT_INTERVAL_MS = 400;

const HTTP_STATUS = Object.freeze({
  CREATED: 201,
  ACCEPTED: 202,
  NO_CONTENT: 204,
  NOT_FOUND: 404,
});

const TEST_COMPETITOR_ID = 'acme-crm';
const EXPECTED_INITIAL_PRICE = '$39/mo';
const EXPECTED_UPDATED_PRICE = '$29/mo';
const PRICE_DROP_ADVANCE_STEPS = 2;
const MIN_UPDATED_SNAPSHOTS = 2;
const MIN_LIVE_LLM_CALLS = 1;

const COMPLETED_SUMMARY_STATUSES = new Set(['READY', 'CACHED']);
const TERMINAL_UNEXPECTED_SUMMARY_STATUSES = new Set([
  'FAILED',
  'INVALID_OUTPUT',
  'CAP_REACHED',
  'FLAPPING_SUPPRESSED',
]);

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url, init) {
  const { headers, ...restInit } = init ?? {};
  const mergedHeaders = new Headers({
    accept: 'application/json',
  });

  if (restInit.body !== undefined) {
    mergedHeaders.set('content-type', 'application/json');
  }

  if (headers) {
    new Headers(headers).forEach((value, key) => {
      mergedHeaders.set(key, value);
    });
  }

  const response = await fetch(url, {
    ...restInit,
    headers: mergedHeaders,
  });
  const text = await response.text();
  let json = null;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
  }
  return { status: response.status, ok: response.ok, body: json };
}

function assertOkResponse(response, description) {
  if (!response.ok) {
    throw new Error(`${description} failed: HTTP ${response.status} ${JSON.stringify(response.body)}`);
  }
}

async function waitForCondition(description, predicate) {
  const deadline = Date.now() + POLL_WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) {
      return result;
    }
    await sleep(POLL_WAIT_INTERVAL_MS);
  }
  throw new Error(`Timed out waiting for: ${description}`);
}

async function resetListingSourceDefaults() {
  const resetRes = await fetchJson(`${LISTING_SOURCE_URL}/control/reset`, {
    method: 'POST',
    body: '{}',
  });
  assertOkResponse(resetRes, 'Reset listing-source defaults');
}

async function main() {
  // 1. Verify frontend HTML + Nginx API proxy health
  const htmlResp = await fetch(FRONTEND_URL);
  if (!htmlResp.ok) {
    throw new Error(`Frontend root returned HTTP ${htmlResp.status}`);
  }
  const html = await htmlResp.text();
  if (!html.includes('CompetitorPulse')) {
    throw new Error('Frontend HTML missing CompetitorPulse title');
  }

  const health = await fetchJson(`${FRONTEND_URL}/api/health`);
  if (!health.ok || !health.body?.ok || !health.body?.db || !health.body?.redis) {
    throw new Error(`Unhealthy backend via frontend proxy: ${JSON.stringify(health)}`);
  }

  // 2. Reset external simulators deterministically BEFORE touching tracked competitors
  let listingSourceConfigured = false;
  try {
    await resetListingSourceDefaults();
    const configureRes = await fetchJson(`${LISTING_SOURCE_URL}/control/configure`, {
      method: 'POST',
      body: JSON.stringify({
        versionIntervalSeconds: 0,
        errorRate: 0,
        timeoutRate: 0,
        partialRate: 0,
        slowRate: 0,
        noise: true,
        formatVariants: true,
      }),
    });
    assertOkResponse(configureRes, 'Configure listing-source deterministic mode');
    listingSourceConfigured = true;

    const mockLlmResetRes = await fetchJson(`${MOCK_LLM_URL}/control/reset`, {
      method: 'POST',
      body: '{}',
    });
    assertOkResponse(mockLlmResetRes, 'Reset mock-llm');

    // 3. Remove any pre-existing acme-crm tracking session (ignoring 404 on fresh DB)
    const deleteRes = await fetchJson(`${FRONTEND_URL}/api/competitors/${TEST_COMPETITOR_ID}`, {
      method: 'DELETE',
    });
    if (
      deleteRes.status !== HTTP_STATUS.NO_CONTENT &&
      deleteRes.status !== HTTP_STATUS.NOT_FOUND
    ) {
      throw new Error(
        `Unexpected DELETE /api/competitors/${TEST_COMPETITOR_ID} response: ${JSON.stringify(deleteRes)}`,
      );
    }

    // 4. Track acme-crm through frontend proxy -> wait for fresh INITIAL_SNAPSHOT baseline ($39/mo)
    const created = await fetchJson(`${FRONTEND_URL}/api/competitors`, {
      method: 'POST',
      body: JSON.stringify({ id: TEST_COMPETITOR_ID }),
    });
    if (created.status !== HTTP_STATUS.CREATED || created.body?.id !== TEST_COMPETITOR_ID) {
      throw new Error(`Unexpected POST /api/competitors response: ${JSON.stringify(created)}`);
    }

    const { baseline, initialCount } = await waitForCondition(
      `initial baseline snapshot (${EXPECTED_INITIAL_PRICE})`,
      async () => {
        const res = await fetchJson(
          `${FRONTEND_URL}/api/competitors/${TEST_COMPETITOR_ID}/snapshots`,
        );
        if (!res.ok || !Array.isArray(res.body)) {
          return null;
        }
        const match = res.body.find(
          (snapshot) =>
            snapshot.summaryStatus === 'INITIAL_SNAPSHOT' &&
            snapshot.price === EXPECTED_INITIAL_PRICE,
        );
        return match ? { baseline: match, initialCount: res.body.length } : null;
      },
    );

    if (baseline.changed !== false || baseline.summary !== null) {
      throw new Error(`Baseline snapshot mismatch: ${JSON.stringify(baseline)}`);
    }

    // 5. Advance acme-crm by 2 steps ($39 -> $29) and trigger immediate poll
    const advanceRes = await fetchJson(`${LISTING_SOURCE_URL}/control/advance`, {
      method: 'POST',
      body: JSON.stringify({ id: TEST_COMPETITOR_ID, steps: PRICE_DROP_ADVANCE_STEPS }),
    });
    assertOkResponse(advanceRes, 'Advance acme-crm listing version');

    const pollRes = await fetchJson(
      `${FRONTEND_URL}/api/competitors/${TEST_COMPETITOR_ID}/poll`,
      { method: 'POST' },
    );
    if (pollRes.status !== HTTP_STATUS.ACCEPTED) {
      throw new Error(`Unexpected POST poll response: ${JSON.stringify(pollRes)}`);
    }

    const minSnapshotsAfterUpdate = Math.max(MIN_UPDATED_SNAPSHOTS, initialCount + 1);
    const updatedSnapshot = await waitForCondition(
      `AI summary ready/cached for price drop (${EXPECTED_UPDATED_PRICE})`,
      async () => {
        const res = await fetchJson(
          `${FRONTEND_URL}/api/competitors/${TEST_COMPETITOR_ID}/snapshots`,
        );
        if (!res.ok || !Array.isArray(res.body) || res.body.length < minSnapshotsAfterUpdate) {
          return null;
        }
        const candidate = res.body.find(
          (snapshot) =>
            snapshot.id !== baseline.id && snapshot.price === EXPECTED_UPDATED_PRICE,
        );
        if (!candidate) {
          return null;
        }
        if (TERMINAL_UNEXPECTED_SUMMARY_STATUSES.has(candidate.summaryStatus)) {
          throw new Error(
            `Price drop snapshot reached unexpected summaryStatus=${candidate.summaryStatus}: ${JSON.stringify(candidate)}`,
          );
        }
        if (
          candidate.changed === true &&
          COMPLETED_SUMMARY_STATUSES.has(candidate.summaryStatus) &&
          typeof candidate.summary === 'string' &&
          candidate.summary.trim().length > 0
        ) {
          return candidate;
        }
        return null;
      },
    );

    // 6. Verify Competitor List reports changedInLast24h = true
    const listRes = await fetchJson(`${FRONTEND_URL}/api/competitors`);
    assertOkResponse(listRes, 'List tracked competitors');
    const acmeEntry = Array.isArray(listRes.body)
      ? listRes.body.find((competitor) => competitor.id === TEST_COMPETITOR_ID)
      : null;
    if (!acmeEntry || acmeEntry.changedInLast24h !== true) {
      throw new Error(`Expected changedInLast24h=true on ${TEST_COMPETITOR_ID}: ${JSON.stringify(acmeEntry)}`);
    }

    // 7. Verify mock-llm stats (callCount >= 1 on fresh LLM call; 0 redundant calls on warm summary_cache hit)
    const llmStats = await fetchJson(`${MOCK_LLM_URL}/control/stats`);
    assertOkResponse(llmStats, 'Fetch mock-llm stats');
    const callCount = llmStats.body?.callCount;
    if (typeof callCount !== 'number') {
      throw new Error(`Unexpected mock-llm stats payload: ${JSON.stringify(llmStats.body)}`);
    }
    if (
      health.body.llmProvider === 'mock' &&
      updatedSnapshot.summaryStatus === 'READY' &&
      callCount < MIN_LIVE_LLM_CALLS
    ) {
      throw new Error(
        `Expected mock-llm callCount >= ${MIN_LIVE_LLM_CALLS} for READY summary, got: ${JSON.stringify(llmStats.body)}`,
      );
    }

    // 8. Restore listing-source defaults
    await resetListingSourceDefaults();
    listingSourceConfigured = false;

    console.log(
      `Verified ${TEST_COMPETITOR_ID} (${EXPECTED_INITIAL_PRICE} -> ${EXPECTED_UPDATED_PRICE}): summaryStatus=${updatedSnapshot.summaryStatus}, mockLlmCalls=${callCount}`,
    );
    console.log('DOCKER_E2E_VERIFIED');
  } finally {
    if (listingSourceConfigured) {
      await resetListingSourceDefaults().catch(() => undefined);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
