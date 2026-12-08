export const TIME_MS = {
  SECOND: 1_000,
  MINUTE: 60_000,
  HOUR: 3_600_000,
  DAY: 86_400_000,
} as const;

export const QUEUE_NAMES = {
  POLL_COMPETITOR: 'poll-competitor',
  SUMMARIZE_SNAPSHOT: 'summarize-snapshot',
} as const;

export const JOB_NAMES = {
  POLL: 'poll',
  SUMMARIZE: 'summarize',
} as const;

export const IN_FLIGHT_JOB_STATES: ReadonlySet<string> = new Set([
  'waiting',
  'prioritized',
  'delayed',
  'active',
  'waiting-children',
]);

export const DI_TOKENS = {
  LLM_PROVIDER: Symbol('LLM_PROVIDER'),
  LLM_GATEWAY: Symbol('LLM_GATEWAY'),
  LLM_TRACER: Symbol('LLM_TRACER'),
  RATE_LIMITER: Symbol('RATE_LIMITER'),
  LISTING_SOURCE_CLIENT: Symbol('LISTING_SOURCE_CLIENT'),
  REDIS_CLIENT: Symbol('REDIS_CLIENT'),
  REDIS_INFRA: Symbol('REDIS_INFRA'),
} as const;

export const DOMAIN_CONSTANTS = {
  REQUIRED_LISTING_FIELDS: ['title', 'tagline', 'price', 'description'] as const,
  COMPETITOR_ID_MIN_LENGTH: 1,
  COMPETITOR_ID_MAX_LENGTH: 128,
  COMPETITOR_ID_PATTERN: /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
  REQUEST_ID_PATTERN: /^[a-zA-Z0-9._-]{1,128}$/,
  ISO_DATE_PREFIX_LENGTH: 10,
  MINOR_UNITS_PER_MAJOR: 100,
  MINOR_UNIT_DECIMAL_PLACES: 2,
  SINGLE_DIGIT_TENTHS_MULTIPLIER: 10,
  MAX_UNICODE_CODE_POINT: 0x10ffff,
  UNICODE_SURROGATE_MIN: 0xd800,
  UNICODE_SURROGATE_MAX: 0xdfff,
  FLAPPING_WINDOW_HOURS: 24,
  FLAPPING_SCAN_LIMIT: 100,
  FLAPPING_MIN_TRANSITIONS: 2,
  DEFAULT_SNAPSHOT_LIMIT: 200,
  MAX_SNAPSHOT_LIMIT: 500,
  MAX_HTTP_RESPONSE_BYTES: 512 * 1024,
  PROMPT_FIELD_MAX_CHARS: 2_000,
  PROMPT_PREVIEW_MAX_CHARS: 240,
  LLM_SUMMARY_MIN_LENGTH: 10,
  LLM_SUMMARY_MAX_LENGTH: 600,
  LLM_RAW_RESPONSE_MAX_LENGTH: 4_000,
  LLM_DEFAULT_CONCURRENCY: 5,
  LLM_RETRY_ATTEMPTS: 3,
  LLM_RETRY_BACKOFF_MS: 2_000,
  LLM_TRACER_TIMEOUT_MS: 3_000,
  LLM_CB_TIMEOUT_BUFFER_MS: 500,
  LLM_CB_MIN_ROLLING_TIMEOUT_MS: 60_000,
  LLM_CB_ROLLING_TIMEOUT_MULTIPLIER: 3,
  LLM_CB_ROLLING_BUCKETS: 10,
  LLM_CB_MAX_ERROR_PERCENT: 99,
  LLM_CB_MAX_DEFER_ATTEMPTS: 3,
  LLM_CB_DEFER_JITTER_MS: 500,
  SUMMARY_LOCK_BUFFER_MS: 10_000,
  SUMMARY_MANUAL_RETRY_DELAY_MS: 1_000,
  POLL_DISPATCH_BATCH_SIZE: 50,
  POLL_CONCURRENCY: 5,
  POLL_PRIORITY_IMMEDIATE: 1,
  POLL_PRIORITY_SCHEDULED: 5,
  POLL_MIN_CLAIM_LEASE_MS: 15_000,
  POLL_RATE_LIMIT_MAX_DELAYS: 8,
  POLL_DELAY_JITTER_MS: 150,
  QUEUE_REMOVE_ON_COMPLETE: 100,
  QUEUE_REMOVE_ON_FAIL: 200,
  REDIS_MAX_RETRIES_PER_REQUEST: 3,
  RATE_LIMIT_MIN_BUCKET_TTL_SECONDS: 60,
  RATE_LIMIT_TTL_SAFETY_MULTIPLIER: 2,
  RATE_LIMIT_MIN_WAIT_MS: 50,
  RATE_LIMIT_DEFAULT_RETRY_AFTER_MS: 1_000,
  RATE_LIMIT_MIN_RETRY_AFTER_MS: 100,
  RATE_LIMIT_MAX_RETRY_AFTER_MS: 60_000,
  OUTBOX_SWEEP_INTERVAL_MS: 30_000,
  OUTBOX_STALE_BUFFER_MS: 15_000,
  OUTBOX_SWEEP_BATCH_SIZE: 100,
  ADAPTIVE_BACKOFF_UNCHANGED_THRESHOLD: 4,
  ADAPTIVE_MAX_BACKOFF_STEP: 6,
  NOT_FOUND_BACKOFF_THRESHOLD: 1,
  NOT_FOUND_MAX_BACKOFF_EXPONENT: 10,
  BACKOFF_MULTIPLIER: 2,
  RECENT_CHANGE_WINDOW_HOURS: 24,
} as const;

export const REDIS_KEYS = {
  RATE_LIMIT_BUCKET: 'competitor_pulse:rate_limit:bucket',
  RATE_LIMIT_PAUSED_UNTIL: 'competitor_pulse:rate_limit:paused_until',
  SUMMARY_LOCK_PREFIX: 'competitor_pulse:summary_lock:',
} as const;

export const HTTP_STATUS = {
  OK: 200,
  NOT_FOUND: 404,
  TOO_MANY_REQUESTS: 429,
  SERVER_ERROR_MIN: 500,
} as const;

export const SUMMARY_REASONS = {
  INITIAL_SNAPSHOT: 'Initial baseline snapshot — future polls will be compared against this listing.',
  NO_CHANGE: 'No meaningful change since the previous snapshot.',
  STALE_POLL: 'Stale poll response superseded by a newer poll — baseline preserved.',
  PENDING: 'Meaningful change detected — generating AI summary.',
  CACHED: 'Reused cached AI summary for an identical listing change (0 LLM calls used).',
  FLAPPING_SUPPRESSED:
    'Oscillation detected between recently seen variants (likely A/B testing) — AI summary skipped to avoid alert fatigue and save LLM quota.',
  CAP_REACHED: 'Daily AI summary budget reached — snapshot preserved without an AI summary.',
  FAILED: 'AI summary unavailable due to provider error or timeout — snapshot preserved safely.',
  CIRCUIT_OPEN:
    'AI provider temporarily paused by circuit breaker after repeated failures — snapshot preserved safely.',
  CIRCUIT_OPEN_DEFERRED:
    'AI provider circuit breaker is open — summary automatically deferred and will retry once the provider recovers.',
  INVALID_OUTPUT: 'AI provider returned an unusable response — snapshot preserved safely.',
  POLL_FAILED: 'Upstream fetch failed — previous baseline preserved.',
  POLL_TIMEOUT: 'Upstream request timed out — previous baseline preserved.',
  INCOMPLETE_LISTING:
    'Incomplete listing received from data source (missing or empty required field) — diff skipped to prevent false alerts.',
  DELISTED_TRANSITION:
    'Competitor listing disappeared from the data source (HTTP 404). No AI diff generated because listing content is absent.',
  DELISTED_ONGOING: 'Competitor listing remains unavailable at the data source (HTTP 404).',
  RELISTED_UNCHANGED:
    'Competitor listing reappeared at the data source with no content changes since it was last available.',
  NOT_FOUND:
    'Competitor ID was not found at the data source (HTTP 404). Polling will continue on a slower backoff schedule.',
} as const;
