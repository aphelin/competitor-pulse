import { computeNextPollDelayMs } from './adaptive-schedule';

describe('adaptive-schedule', () => {
  const base = {
    baseIntervalMs: 30_000,
    adaptiveBackoffEnabled: true,
    adaptiveMaxIntervalMs: 300_000,
    notFoundMaxBackoffMs: 600_000,
  };

  it('keeps base interval for unchanged OK polls when adaptive backoff is disabled', () => {
    expect(
      computeNextPollDelayMs({
        ...base,
        adaptiveBackoffEnabled: false,
        pollStatus: 'OK',
        consecutiveNotFound: 0,
        consecutiveUnchanged: 20,
      }),
    ).toBe(30_000);
  });

  it('backs off exponentially on NOT_FOUND starting at the first 404 even when adaptive backoff is disabled', () => {
    const first = computeNextPollDelayMs({
      ...base,
      adaptiveBackoffEnabled: false,
      pollStatus: 'NOT_FOUND',
      consecutiveNotFound: 1,
      consecutiveUnchanged: 0,
    });
    const second = computeNextPollDelayMs({
      ...base,
      adaptiveBackoffEnabled: false,
      pollStatus: 'NOT_FOUND',
      consecutiveNotFound: 2,
      consecutiveUnchanged: 0,
    });
    const capped = computeNextPollDelayMs({
      ...base,
      adaptiveBackoffEnabled: false,
      pollStatus: 'NOT_FOUND',
      consecutiveNotFound: 15,
      consecutiveUnchanged: 0,
    });

    expect(first).toBe(60_000);
    expect(second).toBe(120_000);
    expect(capped).toBe(600_000);
  });

  it('backs off stable competitors when adaptive backoff is enabled and respects adaptiveMaxIntervalMs', () => {
    const stable = computeNextPollDelayMs({
      ...base,
      adaptiveBackoffEnabled: true,
      pollStatus: 'OK',
      consecutiveNotFound: 0,
      consecutiveUnchanged: 4,
    });
    const capped = computeNextPollDelayMs({
      ...base,
      adaptiveBackoffEnabled: true,
      pollStatus: 'OK',
      consecutiveNotFound: 0,
      consecutiveUnchanged: 100,
    });

    expect(stable).toBe(60_000);
    expect(capped).toBe(300_000);
  });
});
