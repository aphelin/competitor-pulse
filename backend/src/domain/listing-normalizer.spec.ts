import { normalizeListing } from './listing-normalizer';

describe('listing-normalizer', () => {
  it('ignores noise fields, shuffled keys, HTML entities, and price formatting differences', () => {
    const first = normalizeListing({
      title: 'Acme CRM',
      tagline: 'Simple CRM for small teams',
      price: '$39/mo',
      description: 'Track leads & deals in one place.',
      renderedAt: '2026-09-10T10:00:00Z',
      requestId: 'req-1',
      promoBanner: 'Spring sale',
      viewerCount: 42,
      cache: { hit: true, ageSeconds: 10 },
    });

    const second = normalizeListing({
      cache: { hit: false, ageSeconds: 299 },
      description: '  Track  leads &amp; deals\nin one place. ',
      price: 'USD 39.00 per month',
      promoBanner: null,
      tagline: 'Simple&nbsp;CRM  for small teams\n',
      title: '  Acme CRM ',
      viewerCount: 199,
      requestId: 'req-2',
      renderedAt: '2026-09-10T10:15:00Z',
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.listing.contentHash).toBe(second.listing.contentHash);
      expect(second.listing.priceDisplay).toBe('$39/mo');
      expect(second.listing.description).toBe('Track leads & deals in one place.');
    }
  });

  it('rejects incomplete listings when any required field is missing, null, or empty', () => {
    const missingDesc = normalizeListing({
      title: 'Acme CRM',
      tagline: 'Simple CRM',
      price: '$39/mo',
    });
    expect(missingDesc.ok).toBe(false);
    if (!missingDesc.ok) {
      expect(missingDesc.missingFields).toEqual(['description']);
      expect(missingDesc.partialFields.title).toBe('Acme CRM');
      expect(missingDesc.partialFields.description).toBeNull();
    }

    const emptyPrice = normalizeListing({
      title: 'Acme CRM',
      tagline: 'Simple CRM',
      price: '   ',
      description: 'Valid description',
    });
    expect(emptyPrice.ok).toBe(false);
    if (!emptyPrice.ok) {
      expect(emptyPrice.missingFields).toEqual(['price']);
    }

    const nullTitle = normalizeListing({
      title: null,
      tagline: 'Simple CRM',
      price: '$39/mo',
      description: 'Valid description',
    });
    expect(nullTitle.ok).toBe(false);
    if (!nullTitle.ok) {
      expect(nullTitle.missingFields).toEqual(['title']);
    }
  });
});
