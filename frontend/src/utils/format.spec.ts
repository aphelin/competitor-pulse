import { describe, expect, it } from 'vitest';
import { extractErrorMessage, formatTimestamp } from './format';

describe('extractErrorMessage', () => {
  const FALLBACK_MESSAGE = 'Something went wrong';

  it('returns the message for an Error instance', () => {
    expect(extractErrorMessage(new Error('Network timeout'), FALLBACK_MESSAGE)).toBe(
      'Network timeout',
    );
  });

  it('trims leading and trailing whitespace from an Error message', () => {
    expect(extractErrorMessage(new Error('  Service unavailable  '), FALLBACK_MESSAGE)).toBe(
      'Service unavailable',
    );
  });

  it('returns fallback when Error message is empty or whitespace only', () => {
    expect(extractErrorMessage(new Error(''), FALLBACK_MESSAGE)).toBe(FALLBACK_MESSAGE);
    expect(extractErrorMessage(new Error('   '), FALLBACK_MESSAGE)).toBe(FALLBACK_MESSAGE);
  });

  it('returns fallback for non-Error thrown values', () => {
    expect(extractErrorMessage('plain string error', FALLBACK_MESSAGE)).toBe(FALLBACK_MESSAGE);
    expect(extractErrorMessage({ message: 'object error' }, FALLBACK_MESSAGE)).toBe(
      FALLBACK_MESSAGE,
    );
    expect(extractErrorMessage(null, FALLBACK_MESSAGE)).toBe(FALLBACK_MESSAGE);
    expect(extractErrorMessage(undefined, FALLBACK_MESSAGE)).toBe(FALLBACK_MESSAGE);
    expect(extractErrorMessage(500, FALLBACK_MESSAGE)).toBe(FALLBACK_MESSAGE);
  });
});

describe('formatTimestamp', () => {
  it('returns default empty label when timestamp is null or empty', () => {
    expect(formatTimestamp(null)).toBe('Not polled yet');
    expect(formatTimestamp('')).toBe('Not polled yet');
  });

  it('returns custom empty label when provided', () => {
    expect(formatTimestamp(null, 'Never')).toBe('Never');
  });

  it('formats a valid ISO timestamp using Date.toLocaleString', () => {
    const validIso = '2026-12-07T12:34:56.000Z';
    const expected = new Date(validIso).toLocaleString();

    expect(formatTimestamp(validIso)).toBe(expected);
  });

  it('returns the raw input when the date string is invalid', () => {
    const invalidDate = 'not-a-valid-timestamp';
    expect(formatTimestamp(invalidDate)).toBe(invalidDate);
  });
});
