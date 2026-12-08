import { arePricesEqual, normalizePrice } from './price-normalizer';

describe('price-normalizer', () => {
  it('normalizes USD monthly price format variants identically', () => {
    const variants = ['$39/mo', '$39.00/mo', '$39 / month', 'USD 39 per month', '  $39.00 / month\n'];
    const parsed = variants.map(normalizePrice);
    const baseline = parsed[0]!;

    expect(baseline.display).toBe('$39/mo');
    expect(baseline.canonical).toEqual({
      isFree: false,
      amountMinorUnits: 3900,
      currency: 'USD',
      period: 'month',
    });

    for (const candidate of parsed.slice(1)) {
      expect(candidate.display).toBe(baseline.display);
      expect(arePricesEqual(baseline.canonical, candidate.canonical)).toBe(true);
    }
  });

  it('normalizes EUR seat-monthly and annual formats identically', () => {
    const seatVariants = ['€8/seat/mo', '€8.00/seat/mo', '€8 / seat / month', 'EUR 8 per seat per month'];
    const seatParsed = seatVariants.map(normalizePrice);
    expect(seatParsed[0]!.display).toBe('€8/seat/mo');
    for (const candidate of seatParsed.slice(1)) {
      expect(arePricesEqual(seatParsed[0]!.canonical, candidate.canonical)).toBe(true);
    }

    const annualVariants = ['€96/yr', '€96.00/yr', '€96 / year', 'EUR 96 per year'];
    const annualParsed = annualVariants.map(normalizePrice);
    expect(annualParsed[0]!.display).toBe('€96/yr');
    for (const candidate of annualParsed.slice(1)) {
      expect(arePricesEqual(annualParsed[0]!.canonical, candidate.canonical)).toBe(true);
    }
  });

  it('normalizes all free pricing variants identically regardless of currency symbol', () => {
    const freeVariants = ['Free', '$0/mo', 'Free forever', '€0 / month', 'USD 0.00 per year'];
    const parsed = freeVariants.map(normalizePrice);

    for (const item of parsed) {
      expect(item.display).toBe('Free');
      expect(item.canonical.isFree).toBe(true);
      expect(arePricesEqual(parsed[0]!.canonical, item.canonical)).toBe(true);
    }
  });

  it('distinguishes genuine price, currency, and billing period changes', () => {
    expect(arePricesEqual(normalizePrice('$39/mo').canonical, normalizePrice('$29/mo').canonical)).toBe(false);
    expect(arePricesEqual(normalizePrice('€8/seat/mo').canonical, normalizePrice('€10/seat/mo').canonical)).toBe(false);
    expect(arePricesEqual(normalizePrice('€10/seat/mo').canonical, normalizePrice('€96/yr').canonical)).toBe(false);
    expect(arePricesEqual(normalizePrice('€96/yr').canonical, normalizePrice('Free').canonical)).toBe(false);
    expect(arePricesEqual(normalizePrice('$19.99/mo').canonical, normalizePrice('$19.95/mo').canonical)).toBe(false);
  });

  it('prioritizes prefixed dollar symbols and explicit ISO currency codes over bare dollar sign', () => {
    const cadVariants = ['$10 CAD/mo', 'CA$10/mo', 'CAD $10 / month', 'CAD 10 per month', 'ca$10.00/mo'];
    const cadParsed = cadVariants.map(normalizePrice);
    expect(cadParsed[0]!.canonical).toEqual({
      isFree: false,
      amountMinorUnits: 1000,
      currency: 'CAD',
      period: 'month',
    });
    expect(cadParsed[0]!.display).toBe('CAD 10/mo');
    for (const candidate of cadParsed.slice(1)) {
      expect(candidate.display).toBe('CAD 10/mo');
      expect(arePricesEqual(cadParsed[0]!.canonical, candidate.canonical)).toBe(true);
    }

    // CAD must never collide with bare USD
    expect(arePricesEqual(normalizePrice('$10/mo').canonical, cadParsed[0]!.canonical)).toBe(false);

    expect(normalizePrice('AU$29/mo').canonical.currency).toBe('AUD');
    expect(normalizePrice('$29 AUD/mo').canonical.currency).toBe('AUD');
    expect(arePricesEqual(normalizePrice('AU$29/mo').canonical, normalizePrice('$29 AUD/mo').canonical)).toBe(true);

    expect(normalizePrice('US$39/mo').canonical.currency).toBe('USD');
    expect(normalizePrice('$39 USD/mo').canonical.currency).toBe('USD');
    expect(arePricesEqual(normalizePrice('US$39/mo').canonical, normalizePrice('$39/mo').canonical)).toBe(true);

    expect(normalizePrice('NZ$15/mo').canonical.currency).toBe('NZD');
    expect(normalizePrice('$15 NZD/mo').canonical.currency).toBe('NZD');
    expect(normalizePrice('HK$80/mo').canonical.currency).toBe('HKD');
    expect(normalizePrice('$80 HKD/mo').canonical.currency).toBe('HKD');
    expect(normalizePrice('S$12/mo').canonical.currency).toBe('SGD');
    expect(normalizePrice('$12 SGD/mo').canonical.currency).toBe('SGD');
  });

  it('handles generic 3-letter ISO currencies and non-numeric custom pricing safely', () => {
    const sek = normalizePrice('SEK 299 per month');
    expect(sek.canonical).toEqual({
      isFree: false,
      amountMinorUnits: 29900,
      currency: 'SEK',
      period: 'month',
    });
    expect(sek.display).toBe('SEK 299/mo');

    const a = normalizePrice('Contact Sales');
    const b = normalizePrice('  contact   sales\n');
    expect(arePricesEqual(a.canonical, b.canonical)).toBe(true);
    expect(a.display).toBe('Contact Sales');

    const overflow = normalizePrice(`$${'9'.repeat(400)}/mo`);
    expect(overflow.canonical.amountMinorUnits).toBeNull();
    expect(overflow.display).not.toContain('Infinity');
  });
});
