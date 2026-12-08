import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import { DI_TOKENS, DOMAIN_CONSTANTS, REDIS_KEYS, TIME_MS } from '../common/constants';
import { clampRetryAfterMs } from '../common/url-utils';
import { AppConfigService } from '../config/app-config.service';
import { RateLimitDecision, RateLimiter } from './rate-limiter.interface';

const ACQUIRE_TOKEN_LUA = `
pcall(redis.replicate_commands)
local t = redis.call('TIME')
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)

local pausedUntil = tonumber(redis.call('GET', KEYS[2]) or '0')
if pausedUntil > nowMs then
  return {0, pausedUntil - nowMs}
end

local rate = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local ttlSeconds = tonumber(ARGV[3])
local minWaitMs = tonumber(ARGV[4])

local data = redis.call('HMGET', KEYS[1], 'tokens', 'updatedAt')
local tokens = tonumber(data[1])
local updatedAt = tonumber(data[2])

if tokens == nil or updatedAt == nil then
  tokens = capacity
  updatedAt = nowMs
else
  local elapsedMs = math.max(0, nowMs - updatedAt)
  tokens = math.min(capacity, tokens + (elapsedMs / 1000.0) * rate)
end

if tokens >= 1.0 then
  tokens = tokens - 1.0
  redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'updatedAt', tostring(nowMs))
  redis.call('EXPIRE', KEYS[1], ttlSeconds)
  return {1, 0}
end

redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'updatedAt', tostring(nowMs))
redis.call('EXPIRE', KEYS[1], ttlSeconds)
local waitMs = math.ceil(((1.0 - tokens) / rate) * 1000.0)
return {0, math.max(minWaitMs, waitMs)}
`;

const PAUSE_GLOBALLY_LUA = `
pcall(redis.replicate_commands)
local t = redis.call('TIME')
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local durationMs = tonumber(ARGV[1])
local ttlSeconds = tonumber(ARGV[2])
local targetUntil = nowMs + durationMs

local currentUntil = tonumber(redis.call('GET', KEYS[1]) or '0')
if targetUntil > currentUntil then
  redis.call('SET', KEYS[1], tostring(targetUntil), 'PX', durationMs)
  redis.call('HSET', KEYS[2], 'tokens', '0', 'updatedAt', tostring(targetUntil))
  redis.call('EXPIRE', KEYS[2], ttlSeconds)
end
return targetUntil
`;

function parseLuaDecisionReply(raw: unknown): [number, number] {
  if (!Array.isArray(raw) || raw.length < 2) {
    throw new Error('Unexpected Redis Lua rate-limiter reply shape');
  }
  const flag = Number(raw[0]);
  const waitMs = Number(raw[1]);
  if (!Number.isFinite(flag) || !Number.isFinite(waitMs)) {
    throw new Error('Non-numeric Redis Lua rate-limiter reply');
  }
  return [flag, waitMs];
}

@Injectable()
export class RedisRateLimiterService implements RateLimiter {
  constructor(
    @Inject(DI_TOKENS.REDIS_CLIENT) private readonly redis: Redis,
    private readonly config: AppConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(RedisRateLimiterService.name);
  }

  private getBucketParams(): { rate: number; capacity: number; ttlSeconds: number } {
    const rate = this.config.rateLimitRps;
    const capacity = Math.max(1, rate);
    const refillWindowSeconds = Math.ceil(
      (capacity / rate) * DOMAIN_CONSTANTS.RATE_LIMIT_TTL_SAFETY_MULTIPLIER,
    );
    const ttlSeconds = Math.max(
      DOMAIN_CONSTANTS.RATE_LIMIT_MIN_BUCKET_TTL_SECONDS,
      refillWindowSeconds,
    );
    return { rate, capacity, ttlSeconds };
  }

  async tryAcquire(): Promise<RateLimitDecision> {
    const { rate, capacity, ttlSeconds } = this.getBucketParams();
    const keys = [REDIS_KEYS.RATE_LIMIT_BUCKET, REDIS_KEYS.RATE_LIMIT_PAUSED_UNTIL];

    const rawResult: unknown = await this.redis.eval(
      ACQUIRE_TOKEN_LUA,
      keys.length,
      ...keys,
      String(rate),
      String(capacity),
      String(ttlSeconds),
      String(DOMAIN_CONSTANTS.RATE_LIMIT_MIN_WAIT_MS),
    );

    const [allowedFlag, waitMs] = parseLuaDecisionReply(rawResult);
    if (allowedFlag === 1) {
      return { allowed: true };
    }

    const retryAfterMs = Math.max(DOMAIN_CONSTANTS.RATE_LIMIT_MIN_WAIT_MS, waitMs);
    return { allowed: false, retryAfterMs };
  }

  async pauseGlobally(durationMs: number): Promise<void> {
    const clampedMs = clampRetryAfterMs(durationMs);
    const { ttlSeconds } = this.getBucketParams();
    const extendedTtlSeconds = ttlSeconds + Math.ceil(clampedMs / TIME_MS.SECOND);
    const keys = [REDIS_KEYS.RATE_LIMIT_PAUSED_UNTIL, REDIS_KEYS.RATE_LIMIT_BUCKET];

    await this.redis.eval(
      PAUSE_GLOBALLY_LUA,
      keys.length,
      ...keys,
      String(clampedMs),
      String(extendedTtlSeconds),
    );
    this.logger.warn(
      { pauseMs: clampedMs },
      'Globally paused listing-source polling and drained bucket due to 429',
    );
  }
}
