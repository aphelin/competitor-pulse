import { decodeHtmlEntities, normalizeText } from './text-normalizer';

describe('text-normalizer', () => {
  it('decodes named and numeric HTML entities', () => {
    expect(decodeHtmlEntities('Track leads &amp; deals')).toBe('Track leads & deals');
    expect(decodeHtmlEntities('Simple&nbsp;CRM')).toBe('Simple CRM');
    expect(decodeHtmlEntities('&lt;tag&gt; &quot;quoted&quot; &#39;ok&#39; &#x26;')).toBe(
      '<tag> "quoted" \'ok\' &',
    );
  });

  it('collapses whitespace, newlines, and non-breaking spaces identically', () => {
    const baseline = normalizeText('Track leads & deals in one place.');
    const noisyVariants = [
      '  Track leads &amp; deals in one place. \n',
      'Track  leads   & deals\tin\u00A0one   place.',
      'Track&nbsp;leads &amp; deals in  one place.\r\n',
    ];

    for (const variant of noisyVariants) {
      expect(normalizeText(variant)).toBe(baseline);
    }
  });

  it('safely ignores out-of-range numeric entities, surrogates, and strips NUL bytes without throwing', () => {
    expect(decodeHtmlEntities('Bad &#99999999; and &#x110000; and &#xD800; and &#0;')).toBe(
      'Bad &#99999999; and &#x110000; and &#xD800; and &#0;',
    );
    expect(normalizeText('Hello\u0000World')).toBe('HelloWorld');
  });
});
