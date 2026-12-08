import { DOMAIN_CONSTANTS } from '../common/constants';
import { DomainPollStatus } from './snapshot-differ';

export interface AdaptiveScheduleInput {
  readonly baseIntervalMs: number;
  readonly adaptiveBackoffEnabled: boolean;
  readonly adaptiveMaxIntervalMs: number;
  readonly notFoundMaxBackoffMs: number;
  readonly pollStatus: DomainPollStatus;
  readonly consecutiveNotFound: number;
  readonly consecutiveUnchanged: number;
}

export function computeNextPollDelayMs(input: AdaptiveScheduleInput): number {
  const {
    baseIntervalMs,
    adaptiveBackoffEnabled,
    adaptiveMaxIntervalMs,
    notFoundMaxBackoffMs,
    pollStatus,
    consecutiveNotFound,
    consecutiveUnchanged,
  } = input;

  if (
    pollStatus === 'NOT_FOUND' &&
    consecutiveNotFound >= DOMAIN_CONSTANTS.NOT_FOUND_BACKOFF_THRESHOLD
  ) {
    const exponent = consecutiveNotFound - DOMAIN_CONSTANTS.NOT_FOUND_BACKOFF_THRESHOLD + 1;
    const cappedExponent = Math.min(exponent, DOMAIN_CONSTANTS.NOT_FOUND_MAX_BACKOFF_EXPONENT);
    const multiplier = Math.pow(DOMAIN_CONSTANTS.BACKOFF_MULTIPLIER, cappedExponent);
    return Math.min(baseIntervalMs * multiplier, notFoundMaxBackoffMs);
  }

  if (!adaptiveBackoffEnabled) {
    return baseIntervalMs;
  }

  if (
    pollStatus === 'OK' &&
    consecutiveUnchanged >= DOMAIN_CONSTANTS.ADAPTIVE_BACKOFF_UNCHANGED_THRESHOLD
  ) {
    const step =
      Math.floor(
        (consecutiveUnchanged - DOMAIN_CONSTANTS.ADAPTIVE_BACKOFF_UNCHANGED_THRESHOLD) /
          DOMAIN_CONSTANTS.ADAPTIVE_BACKOFF_UNCHANGED_THRESHOLD,
      ) + 1;
    const cappedStep = Math.min(step, DOMAIN_CONSTANTS.ADAPTIVE_MAX_BACKOFF_STEP);
    const multiplier = Math.pow(DOMAIN_CONSTANTS.BACKOFF_MULTIPLIER, cappedStep);
    return Math.min(baseIntervalMs * multiplier, adaptiveMaxIntervalMs);
  }

  return baseIntervalMs;
}
