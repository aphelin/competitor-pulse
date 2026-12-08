import { CanonicalListing, normalizeListing } from './listing-normalizer';
import { countVersionTransitions, evaluatePollSnapshot } from './snapshot-differ';

function mustNormalize(raw: Record<string, unknown>): CanonicalListing {
  const result = normalizeListing(raw);
  if (!result.ok) {
    throw new Error(`Expected valid listing, missing: ${result.missingFields.join(',')}`);
  }
  return result.listing;
}

describe('snapshot-differ', () => {
  const listingA = mustNormalize({
    title: 'North Analytics',
    tagline: 'Product analytics without the setup tax',
    price: '$199/mo',
    description: 'Event tracking, funnels and retention cohorts.',
  });

  const listingB = mustNormalize({
    title: 'North Analytics',
    tagline: 'Analytics for product teams that ship weekly',
    price: '$199/mo',
    description: 'Event tracking, funnels and retention cohorts.',
  });

  const listingC = mustNormalize({
    title: 'North Analytics',
    tagline: 'Analytics for product teams that ship weekly',
    price: '$199/mo',
    description: 'Event tracking, funnels, retention cohorts and session replay.',
  });

  const listingDiscount = mustNormalize({
    title: 'North Analytics',
    tagline: 'Product analytics without the setup tax',
    price: '$149/mo',
    description: 'Event tracking, funnels and retention cohorts.',
  });

  it('counts distinct version transitions while ignoring consecutive unchanged polls', () => {
    expect(countVersionTransitions([])).toBe(0);
    expect(countVersionTransitions(['a'])).toBe(0);
    expect(countVersionTransitions(['a', 'a', 'a'])).toBe(0);
    expect(countVersionTransitions(['b', 'b', 'b', 'a', 'a'])).toBe(1);
    expect(countVersionTransitions(['a', 'b', 'b', 'a'])).toBe(2);
    expect(countVersionTransitions(['b', 'a', 'b', 'a'])).toBe(3);
  });

  it('treats the first valid listing as baseline without triggering LLM', () => {
    const decision = evaluatePollSnapshot(
      { previousValid: null, recentValidHashes: [], wasDelisted: false },
      { kind: 'OK', listing: listingA },
    );

    expect(decision.changed).toBe(false);
    expect(decision.summaryStatus).toBe('INITIAL_SNAPSHOT');
    expect(decision.shouldUpdateLastValidVersion).toBe(true);
    expect(decision.shouldEnqueueSummary).toBe(false);
  });

  it('skips LLM when content hash is unchanged', () => {
    const decision = evaluatePollSnapshot(
      { previousValid: listingA, recentValidHashes: [listingA.contentHash], wasDelisted: false },
      { kind: 'OK', listing: listingA },
    );

    expect(decision.changed).toBe(false);
    expect(decision.summaryStatus).toBe('NO_CHANGE');
    expect(decision.shouldEnqueueSummary).toBe(false);
  });

  it('allows a single rollback (A -> B -> A) and suppresses only true oscillation (A -> B -> A -> B -> ...), while allowing brand-new changes and price reverts', () => {
    // 1. First shift A -> B triggers LLM (0 prior transitions)
    const shiftToB = evaluatePollSnapshot(
      { previousValid: listingA, recentValidHashes: [listingA.contentHash], wasDelisted: false },
      { kind: 'OK', listing: listingB },
    );
    expect(shiftToB.changed).toBe(true);
    expect(shiftToB.changeTypes).toEqual(['TAGLINE']);
    expect(shiftToB.summaryStatus).toBe('PENDING');
    expect(shiftToB.shouldEnqueueSummary).toBe(true);

    // 2. Single legitimate rollback B -> A (only 1 transition A -> B in window, even after repeated B NO_CHANGE polls) is ALLOWED
    const legitimateRollback = evaluatePollSnapshot(
      {
        previousValid: listingB,
        recentValidHashes: [
          listingB.contentHash,
          listingB.contentHash,
          listingB.contentHash,
          listingA.contentHash,
        ],
        wasDelisted: false,
      },
      { kind: 'OK', listing: listingA },
    );
    expect(legitimateRollback.changed).toBe(true);
    expect(legitimateRollback.changeTypes).toEqual(['TAGLINE']);
    expect(legitimateRollback.summaryStatus).toBe('PENDING');
    expect(legitimateRollback.shouldEnqueueSummary).toBe(true);
    expect(legitimateRollback.shouldUpdateLastValidVersion).toBe(true);

    // 3. Subsequent flip A -> B now has >= 2 prior transitions (A -> B -> A) -> FLAPPING_SUPPRESSED
    const flapToB = evaluatePollSnapshot(
      {
        previousValid: listingA,
        recentValidHashes: [listingA.contentHash, listingB.contentHash, listingA.contentHash],
        wasDelisted: false,
      },
      { kind: 'OK', listing: listingB },
    );
    expect(flapToB.changed).toBe(false);
    expect(flapToB.summaryStatus).toBe('FLAPPING_SUPPRESSED');
    expect(flapToB.shouldEnqueueSummary).toBe(false);
    expect(flapToB.shouldUpdateLastValidVersion).toBe(true);

    // 4. Subsequent flip B -> A (3 prior transitions) -> STILL FLAPPING_SUPPRESSED
    const flapToA = evaluatePollSnapshot(
      {
        previousValid: listingB,
        recentValidHashes: [
          listingB.contentHash,
          listingA.contentHash,
          listingB.contentHash,
          listingA.contentHash,
        ],
        wasDelisted: false,
      },
      { kind: 'OK', listing: listingA },
    );
    expect(flapToA.changed).toBe(false);
    expect(flapToA.summaryStatus).toBe('FLAPPING_SUPPRESSED');
    expect(flapToA.shouldEnqueueSummary).toBe(false);
    expect(flapToA.shouldUpdateLastValidVersion).toBe(true);

    // 5. Brand-new feature addition (C) was never seen in window -> triggers LLM even during oscillation
    const newFeature = evaluatePollSnapshot(
      {
        previousValid: listingB,
        recentValidHashes: [
          listingB.contentHash,
          listingA.contentHash,
          listingB.contentHash,
          listingA.contentHash,
        ],
        wasDelisted: false,
      },
      { kind: 'OK', listing: listingC },
    );
    expect(newFeature.changed).toBe(true);
    expect(newFeature.changeTypes).toEqual(['DESCRIPTION']);
    expect(newFeature.summaryStatus).toBe('PENDING');
    expect(newFeature.shouldEnqueueSummary).toBe(true);

    // 6. Price revert ($149 -> $199) is NEVER suppressed even with >= 2 recent transitions
    const priceRevert = evaluatePollSnapshot(
      {
        previousValid: listingDiscount,
        recentValidHashes: [
          listingDiscount.contentHash,
          listingA.contentHash,
          listingDiscount.contentHash,
          listingA.contentHash,
        ],
        wasDelisted: false,
      },
      { kind: 'OK', listing: listingA },
    );
    expect(priceRevert.changed).toBe(true);
    expect(priceRevert.changeTypes).toEqual(['PRICE']);
    expect(priceRevert.summaryStatus).toBe('PENDING');
    expect(priceRevert.shouldEnqueueSummary).toBe(true);
  });

  it('preserves baseline on incomplete, error, and timeout polls', () => {
    const incomplete = evaluatePollSnapshot(
      { previousValid: listingA, recentValidHashes: [listingA.contentHash], wasDelisted: false },
      {
        kind: 'INCOMPLETE',
        missingFields: ['price'],
        partialFields: { title: 'North', tagline: 'Tag', price: null, description: 'Desc' },
      },
    );
    expect(incomplete.pollStatus).toBe('INCOMPLETE');
    expect(incomplete.changed).toBe(false);
    expect(incomplete.shouldUpdateLastValidVersion).toBe(false);
    expect(incomplete.shouldEnqueueSummary).toBe(false);

    const errored = evaluatePollSnapshot(
      { previousValid: listingA, recentValidHashes: [listingA.contentHash], wasDelisted: false },
      { kind: 'ERROR', message: 'HTTP 502 Bad Gateway' },
    );
    expect(errored.pollStatus).toBe('ERROR');
    expect(errored.shouldUpdateLastValidVersion).toBe(false);
  });

  it('handles unknown IDs, delisting transitions, and symmetric relisting cleanly', () => {
    const unknown = evaluatePollSnapshot(
      { previousValid: null, recentValidHashes: [], wasDelisted: false },
      { kind: 'NOT_FOUND' },
    );
    expect(unknown.summaryStatus).toBe('NOT_FOUND');
    expect(unknown.changed).toBe(false);

    const firstDelist = evaluatePollSnapshot(
      { previousValid: listingA, recentValidHashes: [listingA.contentHash], wasDelisted: false },
      { kind: 'NOT_FOUND' },
    );
    expect(firstDelist.summaryStatus).toBe('DELISTED');
    expect(firstDelist.changed).toBe(true);
    expect(firstDelist.changeTypes).toEqual(['DELISTED']);
    expect(firstDelist.nextIsCurrentlyDelisted).toBe(true);
    expect(firstDelist.shouldUpdateLastValidVersion).toBe(false);

    const secondDelist = evaluatePollSnapshot(
      { previousValid: listingA, recentValidHashes: [listingA.contentHash], wasDelisted: true },
      { kind: 'NOT_FOUND' },
    );
    expect(secondDelist.changed).toBe(false);
    expect(secondDelist.changeTypes).toEqual([]);
    expect(secondDelist.nextIsCurrentlyDelisted).toBe(true);

    // Relisted with identical content -> symmetric with DELISTED (changed: true, ['RELISTED'], 0 LLM calls)
    const relistedUnchanged = evaluatePollSnapshot(
      { previousValid: listingA, recentValidHashes: [listingA.contentHash], wasDelisted: true },
      { kind: 'OK', listing: listingA },
    );
    expect(relistedUnchanged.changed).toBe(true);
    expect(relistedUnchanged.changeTypes).toEqual(['RELISTED']);
    expect(relistedUnchanged.summaryStatus).toBe('RELISTED_UNCHANGED');
    expect(relistedUnchanged.nextIsCurrentlyDelisted).toBe(false);
    expect(relistedUnchanged.shouldEnqueueSummary).toBe(false);

    // Relisted with changed content -> prepends RELISTED and enqueues LLM summary (never suppressed as flapping)
    const relistedWithChanges = evaluatePollSnapshot(
      {
        previousValid: listingA,
        recentValidHashes: [listingA.contentHash, listingB.contentHash, listingA.contentHash],
        wasDelisted: true,
      },
      { kind: 'OK', listing: listingB },
    );
    expect(relistedWithChanges.changed).toBe(true);
    expect(relistedWithChanges.changeTypes).toEqual(['RELISTED', 'TAGLINE']);
    expect(relistedWithChanges.summaryStatus).toBe('PENDING');
    expect(relistedWithChanges.nextIsCurrentlyDelisted).toBe(false);
    expect(relistedWithChanges.shouldUpdateLastValidVersion).toBe(true);
    expect(relistedWithChanges.shouldEnqueueSummary).toBe(true);
  });
});
