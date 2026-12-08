import { clampRetryAfterMs, isHttpOrHttpsUrl } from '../common/url-utils';
import { parseRetryAfterMs } from './retry-after.parser';

describe('retry-after.parser and url-utils', () => {
  it('parses integer seconds and clamps to bounds including NaN/Infinity safety', () => {
    expect(parseRetryAfterMs('3')).toBe(3_000);
    expect(parseRetryAfterMs('0')).toBe(100);
    expect(parseRetryAfterMs('999')).toBe(60_000);
    expect(clampRetryAfterMs(Number.NaN)).toBe(1_000);
    expect(clampRetryAfterMs(Number.POSITIVE_INFINITY)).toBe(1_000);
    expect(isHttpOrHttpsUrl('https://user:pass@example.com')).toBe(false);
    expect(isHttpOrHttpsUrl('https://example.com')).toBe(true);
  });

  it('parses HTTP-date format relative to now', () => {
    const now = Date.UTC(2026, 8, 10, 12, 0, 0);
    const future = new Date(now + 5_000).toUTCString();
    expect(parseRetryAfterMs(future, now)).toBe(5_000);
  });

  it('falls back safely on missing or garbage headers', () => {
    expect(parseRetryAfterMs(null)).toBe(1_000);
    expect(parseRetryAfterMs('not-a-valid-header')).toBe(1_000);
  });
});
