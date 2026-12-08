export type PollStatus = 'OK' | 'INCOMPLETE' | 'NOT_FOUND' | 'ERROR' | 'TIMEOUT';

export type SummaryStatus =
  | 'INITIAL_SNAPSHOT'
  | 'NO_CHANGE'
  | 'PENDING'
  | 'READY'
  | 'CACHED'
  | 'FLAPPING_SUPPRESSED'
  | 'CAP_REACHED'
  | 'FAILED'
  | 'INVALID_OUTPUT'
  | 'POLL_FAILED'
  | 'INCOMPLETE_LISTING'
  | 'DELISTED'
  | 'RELISTED_UNCHANGED'
  | 'NOT_FOUND';

export interface CompetitorItem {
  readonly id: string;
  readonly createdAt: string;
  readonly lastPolledAt: string | null;
  readonly lastPollStatus: PollStatus | null;
  readonly changedInLast24h: boolean;
  readonly lastChangedAt: string | null;
  readonly latestTitle: string | null;
  readonly latestPrice: string | null;
  readonly isCurrentlyDelisted: boolean;
}

export interface SnapshotItem {
  readonly id: string;
  readonly fetchedAt: string;
  readonly pollStatus: PollStatus;
  readonly title: string | null;
  readonly tagline: string | null;
  readonly price: string | null;
  readonly description: string | null;
  readonly changed: boolean;
  readonly changeTypes: readonly string[];
  readonly summary: string | null;
  readonly summaryStatus: SummaryStatus;
  readonly summaryReason: string | null;
  readonly errorMessage: string | null;
  readonly httpStatus: number | null;
  readonly latencyMs: number | null;
}

export interface HealthStatus {
  readonly ok: boolean;
  readonly db: boolean;
  readonly redis: boolean;
  readonly pollIntervalSeconds: number;
  readonly rateLimitRps: number;
  readonly llmProvider: string;
  readonly llmModel: string;
  readonly llmCircuitState: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
  readonly llmUsage: {
    readonly date: string;
    readonly used: number;
    readonly cap: number;
  };
}
