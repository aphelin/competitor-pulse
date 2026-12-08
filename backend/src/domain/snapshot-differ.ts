import { DOMAIN_CONSTANTS, SUMMARY_REASONS } from '../common/constants';
import { CanonicalListing, PartialListingFields, RequiredListingField } from './listing-normalizer';
import { arePricesEqual } from './price-normalizer';

export const CHANGE_TYPES = [
  'TITLE',
  'TAGLINE',
  'PRICE',
  'DESCRIPTION',
  'DELISTED',
  'RELISTED',
] as const;

export type ChangeType = (typeof CHANGE_TYPES)[number];

const CHANGE_TYPE_SET: ReadonlySet<string> = new Set<string>(CHANGE_TYPES);

export function isChangeType(value: string): value is ChangeType {
  return CHANGE_TYPE_SET.has(value);
}

export type DomainPollStatus = 'OK' | 'INCOMPLETE' | 'NOT_FOUND' | 'ERROR' | 'TIMEOUT';

export type DomainSummaryStatus =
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

export type PollEvaluationInput =
  | { readonly kind: 'OK'; readonly listing: CanonicalListing }
  | {
      readonly kind: 'INCOMPLETE';
      readonly missingFields: readonly RequiredListingField[];
      readonly partialFields: PartialListingFields;
    }
  | { readonly kind: 'NOT_FOUND' }
  | { readonly kind: 'ERROR'; readonly message: string }
  | { readonly kind: 'TIMEOUT'; readonly message: string };

export interface DiffContext {
  readonly previousValid: CanonicalListing | null;
  readonly recentValidHashes: readonly string[];
  readonly wasDelisted: boolean;
}

export interface DiffDecision {
  readonly pollStatus: DomainPollStatus;
  readonly changed: boolean;
  readonly changeTypes: readonly ChangeType[];
  readonly summaryStatus: DomainSummaryStatus;
  readonly summaryReason: string | null;
  readonly shouldUpdateLastValidVersion: boolean;
  readonly shouldEnqueueSummary: boolean;
  readonly nextIsCurrentlyDelisted: boolean;
}

export function countVersionTransitions(hashes: readonly string[]): number {
  let transitions = 0;
  for (let i = 1; i < hashes.length; i += 1) {
    if (hashes[i] !== hashes[i - 1]) {
      transitions += 1;
    }
  }
  return transitions;
}

export function detectChangedFields(
  previous: CanonicalListing,
  current: CanonicalListing,
): readonly ChangeType[] {
  const changes: ChangeType[] = [];
  if (previous.title !== current.title) changes.push('TITLE');
  if (previous.tagline !== current.tagline) changes.push('TAGLINE');
  if (!arePricesEqual(previous.priceCanonical, current.priceCanonical)) changes.push('PRICE');
  if (previous.description !== current.description) changes.push('DESCRIPTION');
  return changes;
}

export function evaluatePollSnapshot(
  context: DiffContext,
  input: PollEvaluationInput,
): DiffDecision {
  switch (input.kind) {
    case 'INCOMPLETE':
      return {
        pollStatus: 'INCOMPLETE',
        changed: false,
        changeTypes: [],
        summaryStatus: 'INCOMPLETE_LISTING',
        summaryReason: `${SUMMARY_REASONS.INCOMPLETE_LISTING} Missing: ${input.missingFields.join(', ')}.`,
        shouldUpdateLastValidVersion: false,
        shouldEnqueueSummary: false,
        nextIsCurrentlyDelisted: context.wasDelisted,
      };

    case 'ERROR':
      return {
        pollStatus: 'ERROR',
        changed: false,
        changeTypes: [],
        summaryStatus: 'POLL_FAILED',
        summaryReason: `${SUMMARY_REASONS.POLL_FAILED} (${input.message})`,
        shouldUpdateLastValidVersion: false,
        shouldEnqueueSummary: false,
        nextIsCurrentlyDelisted: context.wasDelisted,
      };

    case 'TIMEOUT':
      return {
        pollStatus: 'TIMEOUT',
        changed: false,
        changeTypes: [],
        summaryStatus: 'POLL_FAILED',
        summaryReason: `${SUMMARY_REASONS.POLL_TIMEOUT} (${input.message})`,
        shouldUpdateLastValidVersion: false,
        shouldEnqueueSummary: false,
        nextIsCurrentlyDelisted: context.wasDelisted,
      };

    case 'NOT_FOUND': {
      if (context.previousValid === null) {
        return {
          pollStatus: 'NOT_FOUND',
          changed: false,
          changeTypes: [],
          summaryStatus: 'NOT_FOUND',
          summaryReason: SUMMARY_REASONS.NOT_FOUND,
          shouldUpdateLastValidVersion: false,
          shouldEnqueueSummary: false,
          nextIsCurrentlyDelisted: false,
        };
      }

      if (!context.wasDelisted) {
        return {
          pollStatus: 'NOT_FOUND',
          changed: true,
          changeTypes: ['DELISTED'],
          summaryStatus: 'DELISTED',
          summaryReason: SUMMARY_REASONS.DELISTED_TRANSITION,
          shouldUpdateLastValidVersion: false,
          shouldEnqueueSummary: false,
          nextIsCurrentlyDelisted: true,
        };
      }

      return {
        pollStatus: 'NOT_FOUND',
        changed: false,
        changeTypes: [],
        summaryStatus: 'DELISTED',
        summaryReason: SUMMARY_REASONS.DELISTED_ONGOING,
        shouldUpdateLastValidVersion: false,
        shouldEnqueueSummary: false,
        nextIsCurrentlyDelisted: true,
      };
    }

    case 'OK': {
      const { previousValid, recentValidHashes, wasDelisted } = context;
      const { listing } = input;

      if (previousValid === null) {
        return {
          pollStatus: 'OK',
          changed: false,
          changeTypes: [],
          summaryStatus: 'INITIAL_SNAPSHOT',
          summaryReason: SUMMARY_REASONS.INITIAL_SNAPSHOT,
          shouldUpdateLastValidVersion: true,
          shouldEnqueueSummary: false,
          nextIsCurrentlyDelisted: false,
        };
      }

      if (listing.contentHash === previousValid.contentHash) {
        if (wasDelisted) {
          return {
            pollStatus: 'OK',
            changed: true,
            changeTypes: ['RELISTED'],
            summaryStatus: 'RELISTED_UNCHANGED',
            summaryReason: SUMMARY_REASONS.RELISTED_UNCHANGED,
            shouldUpdateLastValidVersion: false,
            shouldEnqueueSummary: false,
            nextIsCurrentlyDelisted: false,
          };
        }

        return {
          pollStatus: 'OK',
          changed: false,
          changeTypes: [],
          summaryStatus: 'NO_CHANGE',
          summaryReason: SUMMARY_REASONS.NO_CHANGE,
          shouldUpdateLastValidVersion: false,
          shouldEnqueueSummary: false,
          nextIsCurrentlyDelisted: false,
        };
      }

      const fieldChangeTypes = detectChangedFields(previousValid, listing);
      const changeTypes: readonly ChangeType[] = wasDelisted
        ? ['RELISTED', ...fieldChangeTypes]
        : fieldChangeTypes;
      const isPriceChange = fieldChangeTypes.includes('PRICE');
      const seenRecently = recentValidHashes.includes(listing.contentHash);
      const recentTransitions = countVersionTransitions(recentValidHashes);

      if (
        !wasDelisted &&
        !isPriceChange &&
        seenRecently &&
        recentTransitions >= DOMAIN_CONSTANTS.FLAPPING_MIN_TRANSITIONS
      ) {
        return {
          pollStatus: 'OK',
          changed: false,
          changeTypes,
          summaryStatus: 'FLAPPING_SUPPRESSED',
          summaryReason: SUMMARY_REASONS.FLAPPING_SUPPRESSED,
          shouldUpdateLastValidVersion: true,
          shouldEnqueueSummary: false,
          nextIsCurrentlyDelisted: false,
        };
      }

      return {
        pollStatus: 'OK',
        changed: true,
        changeTypes,
        summaryStatus: 'PENDING',
        summaryReason: SUMMARY_REASONS.PENDING,
        shouldUpdateLastValidVersion: true,
        shouldEnqueueSummary: true,
        nextIsCurrentlyDelisted: false,
      };
    }
  }
}
