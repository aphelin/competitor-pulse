import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiClient } from '../api/client';
import { RETRIABLE_SUMMARY_STATUSES, UI_CONSTANTS } from '../constants';
import { useAutoRefresh } from '../hooks/useAutoRefresh';
import { SnapshotItem } from '../types';
import { extractErrorMessage, formatTimestamp } from '../utils/format';
import {
  canRetrySnapshotSummary,
  getNoSummaryMessage,
  getSnapshotPollBadge,
  hasSnapshotListingContent,
} from '../utils/status';

interface CompetitorTimelineProps {
  readonly competitorId: string;
  readonly onBack: () => void;
}

const HTTP_STATUS_BAD_REQUEST = 400;

export function CompetitorTimeline({ competitorId, onBack }: CompetitorTimelineProps) {
  const [snapshots, setSnapshots] = useState<SnapshotItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [polling, setPolling] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pollDisabledByError, setPollDisabledByError] = useState(false);

  const activeFetchRef = useRef<AbortController | null>(null);
  const pollRefreshTimeoutRef = useRef<number | null>(null);

  const loadSnapshots = useCallback(async () => {
    activeFetchRef.current?.abort();
    const controller = new AbortController();
    activeFetchRef.current = controller;

    try {
      const data = await apiClient.getSnapshots(competitorId, controller.signal);
      if (controller.signal.aborted) {
        return;
      }
      setSnapshots(data);
      setError(null);
      setPollDisabledByError(false);
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        return;
      }
      setError(extractErrorMessage(err, 'Failed to load timeline'));
      setPollDisabledByError(
        err instanceof ApiError &&
          (err.status === UI_CONSTANTS.HTTP_STATUS_NOT_FOUND ||
            err.status === HTTP_STATUS_BAD_REQUEST),
      );
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [competitorId]);

  const cleanupTimers = useCallback(() => {
    activeFetchRef.current?.abort();
    if (pollRefreshTimeoutRef.current !== null) {
      window.clearTimeout(pollRefreshTimeoutRef.current);
      pollRefreshTimeoutRef.current = null;
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    setPollDisabledByError(false);
  }, [competitorId]);

  useAutoRefresh(loadSnapshots, cleanupTimers);

  async function handlePollNow(): Promise<void> {
    setPolling(true);
    setError(null);
    try {
      await apiClient.triggerPoll(competitorId);
      if (pollRefreshTimeoutRef.current !== null) {
        window.clearTimeout(pollRefreshTimeoutRef.current);
      }
      pollRefreshTimeoutRef.current = window.setTimeout(() => {
        pollRefreshTimeoutRef.current = null;
        void loadSnapshots();
      }, UI_CONSTANTS.POLL_REFRESH_DELAY_MS);
    } catch (err: unknown) {
      setError(extractErrorMessage(err, 'Failed to trigger poll'));
    } finally {
      setPolling(false);
    }
  }

  async function handleRetrySummary(snapshotId: string): Promise<void> {
    setRetryingId(snapshotId);
    setError(null);
    try {
      await apiClient.retrySummary(snapshotId);
      await loadSnapshots();
    } catch (err: unknown) {
      setError(extractErrorMessage(err, 'Failed to retry summary'));
    } finally {
      setRetryingId(null);
    }
  }

  return (
    <section>
      <div className="timeline-toolbar">
        <button type="button" className="secondary-button" onClick={onBack}>
          ← Back to competitors
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={() => void handlePollNow()}
          disabled={polling || pollDisabledByError}
        >
          {polling ? 'Queuing poll...' : 'Poll now'}
        </button>
      </div>

      <h2 className="competitor-heading">{competitorId}</h2>

      {error && (
        <p className="error-banner" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <p className="muted">Loading snapshots...</p>
      ) : snapshots.length === 0 ? (
        !error && (
          <p className="muted">
            No snapshots recorded yet. The initial poll has been queued and will appear
            automatically.
          </p>
        )
      ) : (
        <div className="snapshot-list">
          {snapshots.map((snapshot) => {
            const pollBadge = getSnapshotPollBadge(snapshot);
            const hasListingContent = hasSnapshotListingContent(snapshot);
            const isRetriableIssue = RETRIABLE_SUMMARY_STATUSES.has(snapshot.summaryStatus);
            const canRetrySummary = canRetrySnapshotSummary(snapshot);

            return (
              <article key={snapshot.id} className="snapshot-card">
                <header className="snapshot-header">
                  <time className="snapshot-time" dateTime={snapshot.fetchedAt}>
                    {formatTimestamp(snapshot.fetchedAt)}
                  </time>
                  <div className="badge-group">
                    {pollBadge && <span className={pollBadge.className}>{pollBadge.label}</span>}
                    {snapshot.changeTypes.map((changeType) => (
                      <span key={changeType} className="badge badge-muted">
                        {changeType}
                      </span>
                    ))}
                  </div>
                </header>

                {hasListingContent ? (
                  <div className="listing-fields">
                    <div className="listing-title-line">
                      <strong>{snapshot.title ?? '(missing title)'}</strong>
                      {' — '}
                      <span>{snapshot.tagline ?? '(missing tagline)'}</span>
                    </div>
                    <div className="listing-price">{snapshot.price ?? '(missing price)'}</div>
                    <p className="listing-description">
                      {snapshot.description ?? '(missing description)'}
                    </p>
                  </div>
                ) : (
                  <p className="muted">
                    No listing fields returned on this poll ({snapshot.pollStatus}).
                  </p>
                )}

                <footer className="snapshot-summary-area">
                  {snapshot.summary !== null ? (
                    <div className="summary-text">
                      <em>{snapshot.summary}</em>
                      {snapshot.summaryStatus === 'CACHED' && (
                        <span className="summary-tag"> (cached — 0 LLM calls)</span>
                      )}
                    </div>
                  ) : (
                    <div className="no-summary-row">
                      <span className={isRetriableIssue ? 'summary-warning' : 'muted'}>
                        {getNoSummaryMessage(snapshot)}
                      </span>
                      {canRetrySummary && (
                        <button
                          type="button"
                          className="secondary-button small-button"
                          onClick={() => void handleRetrySummary(snapshot.id)}
                          disabled={retryingId === snapshot.id}
                        >
                          {retryingId === snapshot.id ? 'Retrying...' : 'Retry summary'}
                        </button>
                      )}
                    </div>
                  )}
                </footer>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
