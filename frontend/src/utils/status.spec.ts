import { describe, expect, it } from 'vitest';
import { SUMMARY_STATUS_LABELS } from '../constants';
import { CompetitorItem, SnapshotItem } from '../types';
import {
  canRetrySnapshotSummary,
  getCompetitorStatusBadge,
  getNoSummaryMessage,
  getSnapshotPollBadge,
  hasSnapshotListingContent,
} from './status';

function makeCompetitor(overrides: Partial<CompetitorItem> = {}): CompetitorItem {
  return {
    id: 'acme-crm',
    createdAt: '2026-12-07T10:00:00.000Z',
    lastPolledAt: '2026-12-07T10:05:00.000Z',
    lastPollStatus: 'OK',
    changedInLast24h: false,
    lastChangedAt: null,
    latestTitle: 'Acme CRM',
    latestPrice: '$39/mo',
    isCurrentlyDelisted: false,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<SnapshotItem> = {}): SnapshotItem {
  return {
    id: 'snap-1',
    fetchedAt: '2026-12-07T10:05:00.000Z',
    pollStatus: 'OK',
    title: 'Acme CRM',
    tagline: 'Simple CRM',
    price: '$39/mo',
    description: 'Track leads & deals.',
    changed: false,
    changeTypes: [],
    summary: null,
    summaryStatus: 'NO_CHANGE',
    summaryReason: null,
    errorMessage: null,
    httpStatus: 200,
    latencyMs: 120,
    ...overrides,
  };
}

describe('getCompetitorStatusBadge', () => {
  it('returns awaiting badge when never polled', () => {
    expect(getCompetitorStatusBadge(makeCompetitor({ lastPollStatus: null }))).toEqual({
      label: 'Awaiting first poll',
      className: 'badge badge-muted',
    });
  });

  it('prioritizes delisted badge over generic NOT_FOUND when previously listed', () => {
    expect(
      getCompetitorStatusBadge(
        makeCompetitor({ lastPollStatus: 'NOT_FOUND', isCurrentlyDelisted: true }),
      ),
    ).toEqual({
      label: 'Delisted (404)',
      className: 'badge badge-warn',
    });
  });

  it('returns warning badges for NOT_FOUND and INCOMPLETE polls', () => {
    expect(getCompetitorStatusBadge(makeCompetitor({ lastPollStatus: 'NOT_FOUND' }))).toEqual({
      label: 'Not found (404)',
      className: 'badge badge-warn',
    });
    expect(getCompetitorStatusBadge(makeCompetitor({ lastPollStatus: 'INCOMPLETE' }))).toEqual({
      label: 'Incomplete listing',
      className: 'badge badge-warn',
    });
  });

  it('returns error badges for ERROR and TIMEOUT polls', () => {
    expect(getCompetitorStatusBadge(makeCompetitor({ lastPollStatus: 'ERROR' }))).toEqual({
      label: 'Last poll: ERROR',
      className: 'badge badge-error',
    });
    expect(getCompetitorStatusBadge(makeCompetitor({ lastPollStatus: 'TIMEOUT' }))).toEqual({
      label: 'Last poll: TIMEOUT',
      className: 'badge badge-error',
    });
  });

  it('returns null for healthy OK competitors', () => {
    expect(getCompetitorStatusBadge(makeCompetitor())).toBeNull();
  });
});

describe('getSnapshotPollBadge', () => {
  it('returns appropriate badges for non-OK poll statuses', () => {
    expect(getSnapshotPollBadge(makeSnapshot({ pollStatus: 'INCOMPLETE' }))).toEqual({
      label: 'Incomplete listing',
      className: 'badge badge-warn',
    });
    expect(getSnapshotPollBadge(makeSnapshot({ pollStatus: 'NOT_FOUND' }))).toEqual({
      label: 'Not found (404)',
      className: 'badge badge-warn',
    });
    expect(getSnapshotPollBadge(makeSnapshot({ pollStatus: 'ERROR', httpStatus: 503 }))).toEqual({
      label: 'HTTP 503',
      className: 'badge badge-error',
    });
    expect(getSnapshotPollBadge(makeSnapshot({ pollStatus: 'ERROR', httpStatus: null }))).toEqual({
      label: 'Poll error',
      className: 'badge badge-error',
    });
    expect(getSnapshotPollBadge(makeSnapshot({ pollStatus: 'TIMEOUT' }))).toEqual({
      label: 'Timeout',
      className: 'badge badge-error',
    });
  });

  it('returns Changed badge for changed OK snapshots and null for unchanged OK snapshots', () => {
    expect(getSnapshotPollBadge(makeSnapshot({ changed: true }))).toEqual({
      label: 'Changed',
      className: 'badge badge-changed',
    });
    expect(getSnapshotPollBadge(makeSnapshot({ changed: false }))).toBeNull();
  });
});

describe('getNoSummaryMessage', () => {
  it('prefers explicit summaryReason over static label map', () => {
    expect(
      getNoSummaryMessage(
        makeSnapshot({
          summaryStatus: 'PENDING',
          summaryReason: 'Circuit open — deferred for automatic retry.',
        }),
      ),
    ).toBe('Circuit open — deferred for automatic retry.');
  });

  it('falls back to SUMMARY_STATUS_LABELS when summaryReason is null', () => {
    expect(getNoSummaryMessage(makeSnapshot({ summaryStatus: 'FLAPPING_SUPPRESSED' }))).toBe(
      SUMMARY_STATUS_LABELS.FLAPPING_SUPPRESSED,
    );
  });
});

describe('hasSnapshotListingContent & canRetrySnapshotSummary', () => {
  it('detects whether any listing field is present', () => {
    expect(hasSnapshotListingContent(makeSnapshot())).toBe(true);
    expect(
      hasSnapshotListingContent(
        makeSnapshot({ title: null, tagline: null, price: null, description: null }),
      ),
    ).toBe(false);
    expect(
      hasSnapshotListingContent(
        makeSnapshot({ title: null, tagline: null, price: '$10/mo', description: null }),
      ),
    ).toBe(true);
  });

  it('allows retries only for retriable statuses without an existing summary', () => {
    expect(canRetrySnapshotSummary(makeSnapshot({ summaryStatus: 'FAILED', summary: null }))).toBe(
      true,
    );
    expect(
      canRetrySnapshotSummary(makeSnapshot({ summaryStatus: 'INVALID_OUTPUT', summary: null })),
    ).toBe(true);
    expect(
      canRetrySnapshotSummary(makeSnapshot({ summaryStatus: 'CAP_REACHED', summary: null })),
    ).toBe(true);
    expect(
      canRetrySnapshotSummary(
        makeSnapshot({ summaryStatus: 'FAILED', summary: 'Already populated' }),
      ),
    ).toBe(false);
    expect(canRetrySnapshotSummary(makeSnapshot({ summaryStatus: 'PENDING', summary: null }))).toBe(
      false,
    );
    expect(
      canRetrySnapshotSummary(
        makeSnapshot({ summaryStatus: 'FLAPPING_SUPPRESSED', summary: null }),
      ),
    ).toBe(false);
  });
});
