import { SummaryStatus } from './types';

export const UI_CONSTANTS = {
  AUTO_REFRESH_INTERVAL_MS: 5_000,
  POLL_REFRESH_DELAY_MS: 1_000,
  API_BASE_PATH: '/api',
  HTTP_STATUS_NO_CONTENT: 204,
  HTTP_STATUS_NOT_FOUND: 404,
} as const;

export const RETRIABLE_SUMMARY_STATUSES: ReadonlySet<SummaryStatus> = new Set<SummaryStatus>([
  'FAILED',
  'INVALID_OUTPUT',
  'CAP_REACHED',
]);

export const SUMMARY_STATUS_LABELS: Readonly<Record<SummaryStatus, string>> = {
  INITIAL_SNAPSHOT: 'Initial baseline snapshot — nothing to compare yet.',
  NO_CHANGE: 'No meaningful change since previous snapshot.',
  PENDING: 'Change detected — generating AI summary...',
  READY: 'AI summary ready.',
  CACHED: 'Cached summary reused for an identical listing change.',
  FLAPPING_SUPPRESSED:
    'Oscillation detected between recently seen variants — summary skipped.',
  CAP_REACHED: 'Daily AI summary budget reached — snapshot preserved.',
  FAILED: 'AI summary failed (provider error or timeout) — snapshot preserved.',
  INVALID_OUTPUT: 'AI provider returned unusable output — snapshot preserved.',
  POLL_FAILED: 'Poll failed — previous baseline preserved.',
  INCOMPLETE_LISTING: 'Incomplete listing received — diff skipped.',
  DELISTED: 'Competitor listing is unavailable at the source (HTTP 404).',
  RELISTED_UNCHANGED: 'Competitor reappeared with unchanged listing details.',
  NOT_FOUND: 'Competitor ID was not found at the data source (HTTP 404).',
};
