import { RETRIABLE_SUMMARY_STATUSES, SUMMARY_STATUS_LABELS } from '../constants';
import { CompetitorItem, SnapshotItem } from '../types';

export interface StatusBadge {
  readonly label: string;
  readonly className: string;
}

export function getCompetitorStatusBadge(item: CompetitorItem): StatusBadge | null {
  if (item.lastPollStatus === null) {
    return { label: 'Awaiting first poll', className: 'badge badge-muted' };
  }
  if (item.isCurrentlyDelisted) {
    return { label: 'Delisted (404)', className: 'badge badge-warn' };
  }
  if (item.lastPollStatus === 'NOT_FOUND') {
    return { label: 'Not found (404)', className: 'badge badge-warn' };
  }
  if (item.lastPollStatus === 'INCOMPLETE') {
    return { label: 'Incomplete listing', className: 'badge badge-warn' };
  }
  if (item.lastPollStatus === 'ERROR' || item.lastPollStatus === 'TIMEOUT') {
    return { label: `Last poll: ${item.lastPollStatus}`, className: 'badge badge-error' };
  }
  return null;
}

export function getSnapshotPollBadge(snapshot: SnapshotItem): StatusBadge | null {
  if (snapshot.pollStatus === 'INCOMPLETE') {
    return { label: 'Incomplete listing', className: 'badge badge-warn' };
  }
  if (snapshot.pollStatus === 'NOT_FOUND') {
    return { label: 'Not found (404)', className: 'badge badge-warn' };
  }
  if (snapshot.pollStatus === 'ERROR') {
    return {
      label: snapshot.httpStatus ? `HTTP ${snapshot.httpStatus}` : 'Poll error',
      className: 'badge badge-error',
    };
  }
  if (snapshot.pollStatus === 'TIMEOUT') {
    return { label: 'Timeout', className: 'badge badge-error' };
  }
  if (snapshot.changed) {
    return { label: 'Changed', className: 'badge badge-changed' };
  }
  return null;
}

export function getNoSummaryMessage(snapshot: SnapshotItem): string {
  if (snapshot.summaryReason) {
    return snapshot.summaryReason;
  }
  return SUMMARY_STATUS_LABELS[snapshot.summaryStatus] ?? 'No summary available.';
}

export function hasSnapshotListingContent(snapshot: SnapshotItem): boolean {
  return (
    snapshot.title !== null ||
    snapshot.tagline !== null ||
    snapshot.price !== null ||
    snapshot.description !== null
  );
}

export function canRetrySnapshotSummary(snapshot: SnapshotItem): boolean {
  return snapshot.summary === null && RETRIABLE_SUMMARY_STATUSES.has(snapshot.summaryStatus);
}
