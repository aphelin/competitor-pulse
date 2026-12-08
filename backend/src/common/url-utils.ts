import { DOMAIN_CONSTANTS } from './constants';

export function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

export function isHttpOrHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    // Reject embedded userinfo credentials to avoid leaking secrets in fetch errors/logs
    return parsed.username === '' && parsed.password === '';
  } catch {
    return false;
  }
}

export function clampRetryAfterMs(durationMs: number): number {
  if (!Number.isFinite(durationMs)) {
    return DOMAIN_CONSTANTS.RATE_LIMIT_DEFAULT_RETRY_AFTER_MS;
  }
  return Math.min(
    DOMAIN_CONSTANTS.RATE_LIMIT_MAX_RETRY_AFTER_MS,
    Math.max(DOMAIN_CONSTANTS.RATE_LIMIT_MIN_RETRY_AFTER_MS, Math.ceil(durationMs)),
  );
}
