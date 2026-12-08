import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { DI_TOKENS, TIME_MS } from '../common/constants';

const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

export interface RedisInfraPort {
  checkConnection(): Promise<boolean>;
  acquireLock(key: string, ttlMs: number): Promise<string | null>;
  releaseLock(key: string, token: string): Promise<void>;
}

@Injectable()
export class RedisInfraService implements RedisInfraPort, OnApplicationShutdown {
  constructor(@Inject(DI_TOKENS.REDIS_CLIENT) private readonly redis: Redis) {}

  async onApplicationShutdown(): Promise<void> {
    await this.redis.quit().catch(() => this.redis.disconnect());
  }

  async checkConnection(): Promise<boolean> {
    try {
      const pong = await this.redis.ping();
      return pong === 'PONG';
    } catch {
      return false;
    }
  }

  async acquireLock(key: string, ttlMs: number): Promise<string | null> {
    const token = randomUUID();
    const boundedTtlMs = Number.isFinite(ttlMs)
      ? Math.max(TIME_MS.SECOND, Math.ceil(ttlMs))
      : TIME_MS.SECOND;
    const result = await this.redis.set(key, token, 'PX', boundedTtlMs, 'NX');
    return result === 'OK' ? token : null;
  }

  async releaseLock(key: string, token: string): Promise<void> {
    const keys = [key];
    await this.redis.eval(RELEASE_LOCK_LUA, keys.length, ...keys, token).catch(() => undefined);
  }
}
