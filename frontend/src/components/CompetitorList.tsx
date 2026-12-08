import { FormEvent, useCallback, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import { useAutoRefresh } from '../hooks/useAutoRefresh';
import { CompetitorItem, HealthStatus } from '../types';
import { extractErrorMessage, formatTimestamp } from '../utils/format';
import { getCompetitorStatusBadge } from '../utils/status';

interface CompetitorListProps {
  readonly onSelectCompetitor: (id: string) => void;
}

export function CompetitorList({ onSelectCompetitor }: CompetitorListProps) {
  const [competitors, setCompetitors] = useState<CompetitorItem[]>([]);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [newId, setNewId] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const activeFetchRef = useRef<AbortController | null>(null);

  const loadData = useCallback(async () => {
    activeFetchRef.current?.abort();
    const controller = new AbortController();
    activeFetchRef.current = controller;

    try {
      const [items, healthData] = await Promise.all([
        apiClient.listCompetitors(controller.signal),
        apiClient.getHealth(controller.signal).catch(() => null),
      ]);
      if (controller.signal.aborted) {
        return;
      }
      setCompetitors(items);
      if (healthData) {
        setHealth(healthData);
      }
      setLoadError(null);
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        return;
      }
      setLoadError(extractErrorMessage(err, 'Failed to load competitors'));
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  const abortActiveFetch = useCallback(() => {
    activeFetchRef.current?.abort();
  }, []);

  useAutoRefresh(loadData, abortActiveFetch);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = newId.trim();
    if (!trimmed) {
      setActionError('Please enter a competitor id (e.g. acme-crm).');
      return;
    }

    setSubmitting(true);
    setActionError(null);
    try {
      await apiClient.addCompetitor(trimmed);
      setNewId('');
      await loadData();
    } catch (err: unknown) {
      setActionError(extractErrorMessage(err, 'Failed to add competitor.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRemove(id: string): Promise<void> {
    setRemovingId(id);
    setActionError(null);
    try {
      await apiClient.removeCompetitor(id);
      setCompetitors((prev) => prev.filter((item) => item.id !== id));
    } catch (err: unknown) {
      setActionError(extractErrorMessage(err, 'Failed to remove competitor'));
    } finally {
      setRemovingId(null);
    }
  }

  const displayedError = actionError ?? loadError;

  return (
    <section>
      {health && (
        <div className="status-bar">
          <span>
            LLM: <strong>{health.llmProvider}</strong> ({health.llmModel})
          </span>
          <span>
            Daily LLM budget:{' '}
            <strong>
              {health.llmUsage.used} / {health.llmUsage.cap}
            </strong>
          </span>
          <span>
            Circuit: <strong>{health.llmCircuitState}</strong>
          </span>
          <span>
            Poll interval: <strong>{health.pollIntervalSeconds}s</strong>
          </span>
        </div>
      )}

      <form className="track-form" onSubmit={(e) => void handleSubmit(e)}>
        <input
          type="text"
          value={newId}
          onChange={(e) => setNewId(e.target.value)}
          placeholder="competitor id, e.g. acme-crm"
          aria-label="Competitor ID"
          disabled={submitting}
        />
        <button type="submit" disabled={submitting}>
          {submitting ? 'Tracking...' : 'Track'}
        </button>
      </form>

      {displayedError && (
        <p className="error-banner" role="alert">
          {displayedError}
        </p>
      )}

      {loading ? (
        <p className="muted">Loading tracked competitors...</p>
      ) : competitors.length === 0 ? (
        <p className="muted">No competitors tracked yet. Add one above (for example: acme-crm).</p>
      ) : (
        <ul className="competitor-list">
          {competitors.map((item) => {
            const statusBadge = getCompetitorStatusBadge(item);
            return (
              <li key={item.id} className="competitor-row">
                <div className="competitor-main">
                  <div className="competitor-title-line">
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => onSelectCompetitor(item.id)}
                    >
                      {item.id}
                    </button>

                    {item.changedInLast24h && (
                      <span className="badge badge-changed">Changed in last 24h</span>
                    )}

                    {statusBadge && (
                      <span className={statusBadge.className}>{statusBadge.label}</span>
                    )}
                  </div>

                  <div className="competitor-meta">
                    {item.latestTitle && (
                      <span>
                        {item.latestTitle}
                        {item.latestPrice ? ` (${item.latestPrice})` : ''}
                      </span>
                    )}
                    <span>Last poll: {formatTimestamp(item.lastPolledAt)}</span>
                    {item.lastChangedAt && (
                      <span>Last change: {formatTimestamp(item.lastChangedAt)}</span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  className="secondary-button"
                  disabled={removingId === item.id}
                  onClick={() => void handleRemove(item.id)}
                >
                  {removingId === item.id ? 'Removing...' : 'Remove'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
