import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import { DOMAIN_CONSTANTS, TIME_MS } from '../common/constants';
import { isHttpOrHttpsUrl, stripTrailingSlashes } from '../common/url-utils';

export const APP_ENV_TOKEN = Symbol('APP_ENV_TOKEN');

const FALSE_BOOLEAN_VALUES = new Set(['false', '0', 'no', 'off']);
const TRUE_BOOLEAN_VALUES = new Set(['true', '1', 'yes', 'on']);

function emptyStringToUndefined(val: unknown): unknown {
  return typeof val === 'string' && val.trim() === '' ? undefined : val;
}

function coercedInt(min: number, max: number, defaultValue: number) {
  return z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(min).max(max).default(defaultValue),
  );
}

function coercedNumber(min: number, max: number, defaultValue: number, strictPositive = false) {
  const base = strictPositive
    ? z.coerce.number().positive().max(max)
    : z.coerce.number().min(min).max(max);
  return z.preprocess(emptyStringToUndefined, base.default(defaultValue));
}

function envBoolean(defaultValue: boolean) {
  return z.preprocess(emptyStringToUndefined, z.string().optional()).transform((val) => {
    if (val === undefined) {
      return defaultValue;
    }
    const normalized = val.trim().toLowerCase();
    if (FALSE_BOOLEAN_VALUES.has(normalized)) {
      return false;
    }
    if (TRUE_BOOLEAN_VALUES.has(normalized)) {
      return true;
    }
    return defaultValue;
  });
}

const httpUrlSchema = z
  .string()
  .refine(isHttpOrHttpsUrl, { message: 'Must be a valid http:// or https:// URL without credentials' });

const defaultHttpUrl = (fallback: string) =>
  z.preprocess(emptyStringToUndefined, httpUrlSchema.default(fallback));

const optionalHttpUrlSchema = z
  .preprocess(emptyStringToUndefined, z.string().optional())
  .refine((val) => val === undefined || isHttpOrHttpsUrl(val), {
    message: 'Must be a valid http:// or https:// URL without credentials',
  });

const envSchema = z.object({
  NODE_ENV: z.preprocess(
    emptyStringToUndefined,
    z.enum(['development', 'test', 'production']).default('development'),
  ),
  PORT: coercedInt(1, 65535, 3000),
  LOG_LEVEL: z.preprocess(
    emptyStringToUndefined,
    z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  ),
  CORS_ORIGIN: z.preprocess(emptyStringToUndefined, z.string().default('http://localhost:5173')),

  DATABASE_URL: z.string().min(1),
  REDIS_HOST: z.preprocess(emptyStringToUndefined, z.string().min(1).default('localhost')),
  REDIS_PORT: coercedInt(1, 65535, 6379),

  LISTING_SOURCE_BASE_URL: defaultHttpUrl('http://localhost:4002'),
  LISTING_SOURCE_TIMEOUT_MS: coercedInt(500, 120_000, 12_000),

  POLL_INTERVAL_SECONDS: coercedInt(1, 86_400, 30),
  POLL_SCHEDULER_TICK_MS: coercedInt(200, 60_000, 2_000),
  POLL_SCHEDULER_ENABLED: envBoolean(true),
  RATE_LIMIT_RPS: coercedNumber(0, 1000, 4.5, true),
  ADAPTIVE_BACKOFF_ENABLED: envBoolean(false),
  ADAPTIVE_MAX_INTERVAL_SECONDS: coercedInt(10, 86_400, 3_600),
  NOT_FOUND_MAX_BACKOFF_SECONDS: coercedInt(10, 604_800, 86_400),

  LLM_PROVIDER: z.preprocess(
    emptyStringToUndefined,
    z.enum(['mock', 'openai', 'anthropic', 'gemini']).default('mock'),
  ),
  MOCK_LLM_BASE_URL: defaultHttpUrl('http://localhost:4001/v1'),
  LLM_BASE_URL: optionalHttpUrlSchema,
  LLM_API_KEY: z.preprocess(emptyStringToUndefined, z.string().default('mock-api-key')),
  LLM_MODEL: z.preprocess(emptyStringToUndefined, z.string().min(1).default('mock-llm')),
  LLM_TIMEOUT_MS: coercedInt(500, 120_000, 10_000),
  LLM_DAILY_CAP: coercedInt(0, 1_000_000, 2_000),
  LLM_CONCURRENCY: coercedInt(1, 50, DOMAIN_CONSTANTS.LLM_DEFAULT_CONCURRENCY),

  LLM_CB_VOLUME_THRESHOLD: coercedInt(1, 100, 5),
  LLM_CB_ERROR_PERCENT: coercedNumber(1, DOMAIN_CONSTANTS.LLM_CB_MAX_ERROR_PERCENT, 60),
  LLM_CB_RESET_TIMEOUT_MS: coercedInt(1_000, 300_000, 30_000),

  OUTBOX_SWEEP_INTERVAL_MS: coercedInt(1_000, 600_000, DOMAIN_CONSTANTS.OUTBOX_SWEEP_INTERVAL_MS),

  LANGFUSE_PUBLIC_KEY: z.preprocess(emptyStringToUndefined, z.string().optional()),
  LANGFUSE_SECRET_KEY: z.preprocess(emptyStringToUndefined, z.string().optional()),
  LANGFUSE_BASE_URL: defaultHttpUrl('https://cloud.langfuse.com'),
});

export type AppEnvConfig = z.infer<typeof envSchema>;

@Injectable()
export class AppConfigService {
  private readonly config: AppEnvConfig;

  constructor(@Optional() @Inject(APP_ENV_TOKEN) env: NodeJS.ProcessEnv = process.env) {
    const parsed = envSchema.safeParse(env);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ');
      throw new Error(`Invalid environment configuration: ${issues}`);
    }
    this.config = parsed.data;
  }

  get nodeEnv(): AppEnvConfig['NODE_ENV'] {
    return this.config.NODE_ENV;
  }

  get isProduction(): boolean {
    return this.config.NODE_ENV === 'production';
  }

  get isTest(): boolean {
    return this.config.NODE_ENV === 'test';
  }

  get port(): number {
    return this.config.PORT;
  }

  get logLevel(): AppEnvConfig['LOG_LEVEL'] {
    return this.config.LOG_LEVEL;
  }

  get corsOrigin(): string {
    return this.config.CORS_ORIGIN;
  }

  get databaseUrl(): string {
    return this.config.DATABASE_URL;
  }

  get redisHost(): string {
    return this.config.REDIS_HOST;
  }

  get redisPort(): number {
    return this.config.REDIS_PORT;
  }

  get listingSourceBaseUrl(): string {
    return stripTrailingSlashes(this.config.LISTING_SOURCE_BASE_URL);
  }

  get listingSourceTimeoutMs(): number {
    return this.config.LISTING_SOURCE_TIMEOUT_MS;
  }

  get pollIntervalMs(): number {
    return this.config.POLL_INTERVAL_SECONDS * TIME_MS.SECOND;
  }

  get pollIntervalSeconds(): number {
    return this.config.POLL_INTERVAL_SECONDS;
  }

  get pollClaimLeaseMs(): number {
    return Math.max(this.pollIntervalMs, DOMAIN_CONSTANTS.POLL_MIN_CLAIM_LEASE_MS);
  }

  get pollSchedulerTickMs(): number {
    return this.config.POLL_SCHEDULER_TICK_MS;
  }

  get pollSchedulerEnabled(): boolean {
    return this.config.POLL_SCHEDULER_ENABLED;
  }

  get rateLimitRps(): number {
    return this.config.RATE_LIMIT_RPS;
  }

  get adaptiveBackoffEnabled(): boolean {
    return this.config.ADAPTIVE_BACKOFF_ENABLED;
  }

  get adaptiveMaxIntervalMs(): number {
    return this.config.ADAPTIVE_MAX_INTERVAL_SECONDS * TIME_MS.SECOND;
  }

  get notFoundMaxBackoffMs(): number {
    return this.config.NOT_FOUND_MAX_BACKOFF_SECONDS * TIME_MS.SECOND;
  }

  get llmProvider(): AppEnvConfig['LLM_PROVIDER'] {
    return this.config.LLM_PROVIDER;
  }

  get mockLlmBaseUrl(): string {
    return stripTrailingSlashes(this.config.MOCK_LLM_BASE_URL);
  }

  get llmBaseUrl(): string | undefined {
    return this.config.LLM_BASE_URL ? stripTrailingSlashes(this.config.LLM_BASE_URL) : undefined;
  }

  get llmApiKey(): string {
    return this.config.LLM_API_KEY;
  }

  get llmModel(): string {
    return this.config.LLM_MODEL;
  }

  get llmTimeoutMs(): number {
    return this.config.LLM_TIMEOUT_MS;
  }

  get llmDailyCap(): number {
    return this.config.LLM_DAILY_CAP;
  }

  get llmConcurrency(): number {
    return this.config.LLM_CONCURRENCY;
  }

  get llmCircuitBreakerVolumeThreshold(): number {
    return this.config.LLM_CB_VOLUME_THRESHOLD;
  }

  get llmCircuitBreakerErrorPercent(): number {
    return this.config.LLM_CB_ERROR_PERCENT;
  }

  get llmCircuitBreakerResetTimeoutMs(): number {
    return this.config.LLM_CB_RESET_TIMEOUT_MS;
  }

  get outboxSweepIntervalMs(): number {
    return this.config.OUTBOX_SWEEP_INTERVAL_MS;
  }

  get outboxStaleThresholdMs(): number {
    const totalAttempts = DOMAIN_CONSTANTS.LLM_RETRY_ATTEMPTS;
    const totalBackoffMs =
      DOMAIN_CONSTANTS.LLM_RETRY_BACKOFF_MS * (Math.pow(2, Math.max(0, totalAttempts - 1)) - 1);
    return (
      this.config.LLM_TIMEOUT_MS * totalAttempts +
      totalBackoffMs +
      DOMAIN_CONSTANTS.OUTBOX_STALE_BUFFER_MS
    );
  }

  get langfuseConfig(): { publicKey: string; secretKey: string; baseUrl: string } | null {
    if (!this.config.LANGFUSE_PUBLIC_KEY || !this.config.LANGFUSE_SECRET_KEY) {
      return null;
    }
    return {
      publicKey: this.config.LANGFUSE_PUBLIC_KEY,
      secretKey: this.config.LANGFUSE_SECRET_KEY,
      baseUrl: stripTrailingSlashes(this.config.LANGFUSE_BASE_URL),
    };
  }
}
