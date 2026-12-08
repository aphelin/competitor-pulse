import { DOMAIN_CONSTANTS } from '../common/constants';
import { normalizeText } from './text-normalizer';

export const BILLING_PERIODS = [
  'month',
  'year',
  'seat_month',
  'seat_year',
  'one_time',
] as const;

export type BillingPeriod = (typeof BILLING_PERIODS)[number];

const BILLING_PERIOD_SET: ReadonlySet<string> = new Set<string>(BILLING_PERIODS);

export function isBillingPeriod(value: unknown): value is BillingPeriod {
  return typeof value === 'string' && BILLING_PERIOD_SET.has(value);
}

export interface NormalizedPrice {
  readonly isFree: boolean;
  readonly amountMinorUnits: number | null;
  readonly currency: string | null;
  readonly period: BillingPeriod | null;
  readonly rawNormalized?: string;
}

export interface ParsedPriceResult {
  readonly canonical: NormalizedPrice;
  readonly display: string;
}

const PREFIXED_DOLLAR_TO_CURRENCY: Readonly<Record<string, string>> = {
  CA: 'CAD',
  US: 'USD',
  AU: 'AUD',
  NZ: 'NZD',
  HK: 'HKD',
  S: 'SGD',
};

const SYMBOL_TO_CURRENCY: Readonly<Record<string, string>> = {
  $: 'USD',
  '€': 'EUR',
  '£': 'GBP',
};

const CURRENCY_TO_SYMBOL: Readonly<Record<string, string>> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
};

const PERIOD_DISPLAY_SUFFIX: Readonly<Record<BillingPeriod, string>> = {
  month: '/mo',
  year: '/yr',
  seat_month: '/seat/mo',
  seat_year: '/seat/yr',
  one_time: '',
};

const FREE_TEXT_PATTERN = /^free(?:\s+(?:forever|plan|tier))?$/i;
const PREFIXED_DOLLAR_PATTERN = /\b(CA|US|AU|NZ|HK|S)\$/i;
const KNOWN_CURRENCY_CODE_PATTERN =
  /\b(USD|EUR|GBP|CAD|AUD|NZD|HKD|SGD|CHF|JPY|SEK|NOK|DKK|MXN|BRL|INR|KRW|CNY|PLN)\b/i;
const GENERIC_ISO_CURRENCY_PATTERN = /\b([A-Z]{3})\s*(?=\d)/;
const CURRENCY_SYMBOL_PATTERN = /([$€£])/;
const NUMERIC_AMOUNT_PATTERN = /(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/;

const SEAT_YEAR_PATTERN = /(?:\/|\bper\b)\s*(?:seat|user)\s*(?:\/|\bper\b)\s*(?:yr|year|annually)\b/i;
const SEAT_MONTH_PATTERN = /(?:\/|\bper\b)\s*(?:seat|user)\s*(?:\/|\bper\b)\s*(?:mo|month)\b/i;
const YEAR_PATTERN = /(?:\/|\bper\b|\bannually\b|\byearly\b)\s*(?:yr|year)?\b/i;
const MONTH_PATTERN = /(?:\/|\bper\b|\bmonthly\b)\s*(?:mo|month)?\b/i;

function detectPeriod(cleaned: string): BillingPeriod {
  if (SEAT_YEAR_PATTERN.test(cleaned)) {
    return 'seat_year';
  }
  if (SEAT_MONTH_PATTERN.test(cleaned)) {
    return 'seat_month';
  }
  if (/\b(?:yr|year|yearly|annually)\b/i.test(cleaned) && YEAR_PATTERN.test(cleaned)) {
    return 'year';
  }
  if (/\b(?:mo|month|monthly)\b/i.test(cleaned) && MONTH_PATTERN.test(cleaned)) {
    return 'month';
  }
  return 'one_time';
}

function detectCurrency(cleaned: string): string | null {
  const prefixedDollarMatch = PREFIXED_DOLLAR_PATTERN.exec(cleaned);
  if (prefixedDollarMatch?.[1]) {
    return PREFIXED_DOLLAR_TO_CURRENCY[prefixedDollarMatch[1].toUpperCase()] ?? null;
  }
  const knownCodeMatch = KNOWN_CURRENCY_CODE_PATTERN.exec(cleaned);
  if (knownCodeMatch?.[1]) {
    return knownCodeMatch[1].toUpperCase();
  }
  const genericIsoMatch = GENERIC_ISO_CURRENCY_PATTERN.exec(cleaned);
  if (genericIsoMatch?.[1]) {
    return genericIsoMatch[1];
  }
  const symbolMatch = CURRENCY_SYMBOL_PATTERN.exec(cleaned);
  if (symbolMatch?.[1]) {
    return SYMBOL_TO_CURRENCY[symbolMatch[1]] ?? null;
  }
  return null;
}

function formatCanonicalDisplay(
  amountMinorUnits: number,
  currency: string | null,
  period: BillingPeriod,
): string {
  const major = amountMinorUnits / DOMAIN_CONSTANTS.MINOR_UNITS_PER_MAJOR;
  const amountText =
    amountMinorUnits % DOMAIN_CONSTANTS.MINOR_UNITS_PER_MAJOR === 0
      ? String(major)
      : major.toFixed(DOMAIN_CONSTANTS.MINOR_UNIT_DECIMAL_PLACES);
  const symbol = currency ? CURRENCY_TO_SYMBOL[currency] : undefined;
  const currencyPrefix = symbol ?? (currency ? `${currency} ` : '');
  const periodSuffix = PERIOD_DISPLAY_SUFFIX[period];
  return `${currencyPrefix}${amountText}${periodSuffix}`;
}

function buildUnstructuredFallback(cleaned: string): ParsedPriceResult {
  return {
    canonical: {
      isFree: false,
      amountMinorUnits: null,
      currency: null,
      period: null,
      rawNormalized: cleaned.toLowerCase(),
    },
    display: cleaned,
  };
}

export function normalizePrice(raw: string): ParsedPriceResult {
  const cleaned = normalizeText(raw);

  if (FREE_TEXT_PATTERN.test(cleaned)) {
    return {
      canonical: { isFree: true, amountMinorUnits: 0, currency: null, period: null },
      display: 'Free',
    };
  }

  const amountMatch = NUMERIC_AMOUNT_PATTERN.exec(cleaned);
  if (!amountMatch?.[1]) {
    return buildUnstructuredFallback(cleaned);
  }

  const wholePart = Number.parseInt(amountMatch[1].replace(/,/g, ''), 10);
  const fractionalRaw = amountMatch[2] ?? '';
  const fractionalCents =
    fractionalRaw.length === 0
      ? 0
      : fractionalRaw.length === 1
        ? Number.parseInt(fractionalRaw, 10) * DOMAIN_CONSTANTS.SINGLE_DIGIT_TENTHS_MULTIPLIER
        : Number.parseInt(
            fractionalRaw.slice(0, DOMAIN_CONSTANTS.MINOR_UNIT_DECIMAL_PLACES),
            10,
          );

  const amountMinorUnits = wholePart * DOMAIN_CONSTANTS.MINOR_UNITS_PER_MAJOR + fractionalCents;

  if (!Number.isSafeInteger(amountMinorUnits)) {
    return buildUnstructuredFallback(cleaned);
  }

  if (amountMinorUnits === 0) {
    return {
      canonical: { isFree: true, amountMinorUnits: 0, currency: null, period: null },
      display: 'Free',
    };
  }

  const currency = detectCurrency(cleaned);
  const period = detectPeriod(cleaned);

  return {
    canonical: {
      isFree: false,
      amountMinorUnits,
      currency,
      period,
    },
    display: formatCanonicalDisplay(amountMinorUnits, currency, period),
  };
}

export function parseStoredNormalizedPrice(raw: unknown, fallbackDisplay: string): NormalizedPrice {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return normalizePrice(fallbackDisplay).canonical;
  }

  const record = raw as Record<string, unknown>;
  const isFree = record['isFree'];
  const amountMinorUnits = record['amountMinorUnits'];
  const currency = record['currency'];
  const period = record['period'];
  const rawNormalized = record['rawNormalized'];

  const validAmount =
    amountMinorUnits === null ||
    (typeof amountMinorUnits === 'number' && Number.isSafeInteger(amountMinorUnits));
  const validCurrency = currency === null || typeof currency === 'string';
  const parsedPeriod: BillingPeriod | null | undefined =
    period === null ? null : isBillingPeriod(period) ? period : undefined;
  const validRaw = rawNormalized === undefined || typeof rawNormalized === 'string';

  if (
    typeof isFree !== 'boolean' ||
    !validAmount ||
    !validCurrency ||
    parsedPeriod === undefined ||
    !validRaw
  ) {
    return normalizePrice(fallbackDisplay).canonical;
  }

  return {
    isFree,
    amountMinorUnits,
    currency,
    period: parsedPeriod,
    ...(rawNormalized !== undefined ? { rawNormalized } : {}),
  };
}

export function arePricesEqual(a: NormalizedPrice, b: NormalizedPrice): boolean {
  if (a.isFree && b.isFree) {
    return true;
  }
  return (
    a.isFree === b.isFree &&
    a.amountMinorUnits === b.amountMinorUnits &&
    a.currency === b.currency &&
    a.period === b.period &&
    (a.rawNormalized ?? null) === (b.rawNormalized ?? null)
  );
}
