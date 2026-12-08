export type RateLimitDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterMs: number };

export interface RateLimiter {
  tryAcquire(): Promise<RateLimitDecision>;
  pauseGlobally(durationMs: number): Promise<void>;
}
