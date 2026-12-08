import { DOMAIN_CONSTANTS, TIME_MS } from '../common/constants';
import { clampRetryAfterMs } from '../common/url-utils';

export function parseRetryAfterMs(
  headerValue: string | null,
  nowMs: number = Date.now(),
): number {
  if (!headerValue || headerValue.trim().length === 0) {
    return DOMAIN_CONSTANTS.RATE_LIMIT_DEFAULT_RETRY_AFTER_MS;
  }

  const trimmed = headerValue.trim();
  const numericSeconds = Number(trimmed);
  if (Number.isFinite(numericSeconds) && numericSeconds >= 0) {
    return clampRetryAfterMs(numericSeconds * TIME_MS.SECOND);
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    return clampRetryAfterMs(parsedDateMs - nowMs);
  }

  return DOMAIN_CONSTANTS.RATE_LIMIT_DEFAULT_RETRY_AFTER_MS;
}
