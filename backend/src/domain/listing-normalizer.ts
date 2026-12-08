import { createHash } from 'node:crypto';
import { DOMAIN_CONSTANTS } from '../common/constants';
import { NormalizedPrice, normalizePrice } from './price-normalizer';
import { normalizeText } from './text-normalizer';

export type RequiredListingField = (typeof DOMAIN_CONSTANTS.REQUIRED_LISTING_FIELDS)[number];

export interface PartialListingFields {
  readonly title: string | null;
  readonly tagline: string | null;
  readonly price: string | null;
  readonly description: string | null;
}

export interface CanonicalListing {
  readonly title: string;
  readonly tagline: string;
  readonly priceDisplay: string;
  readonly priceCanonical: NormalizedPrice;
  readonly description: string;
  readonly contentHash: string;
}

export type NormalizeListingResult =
  | { readonly ok: true; readonly listing: CanonicalListing }
  | {
      readonly ok: false;
      readonly missingFields: readonly RequiredListingField[];
      readonly partialFields: PartialListingFields;
    };

function extractNonEmptyString(value: unknown): string | null {
  if (typeof value === 'string') {
    const cleaned = normalizeText(value);
    return cleaned.length > 0 ? cleaned : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

export function computeListingContentHash(fields: {
  title: string;
  tagline: string;
  priceCanonical: NormalizedPrice;
  description: string;
}): string {
  const canonicalPayload = JSON.stringify({
    title: fields.title,
    tagline: fields.tagline,
    price: {
      isFree: fields.priceCanonical.isFree,
      amountMinorUnits: fields.priceCanonical.amountMinorUnits,
      currency: fields.priceCanonical.currency,
      period: fields.priceCanonical.period,
      rawNormalized: fields.priceCanonical.rawNormalized ?? null,
    },
    description: fields.description,
  });

  return createHash('sha256').update(canonicalPayload).digest('hex');
}

export function normalizeListing(rawPayload: unknown): NormalizeListingResult {
  if (typeof rawPayload !== 'object' || rawPayload === null || Array.isArray(rawPayload)) {
    return {
      ok: false,
      missingFields: [...DOMAIN_CONSTANTS.REQUIRED_LISTING_FIELDS],
      partialFields: { title: null, tagline: null, price: null, description: null },
    };
  }

  const record = rawPayload as Record<string, unknown>;
  const title = extractNonEmptyString(record['title']);
  const tagline = extractNonEmptyString(record['tagline']);
  const rawPrice = extractNonEmptyString(record['price']);
  const description = extractNonEmptyString(record['description']);

  const missingFields: RequiredListingField[] = [];
  if (title === null) missingFields.push('title');
  if (tagline === null) missingFields.push('tagline');
  if (rawPrice === null) missingFields.push('price');
  if (description === null) missingFields.push('description');

  if (missingFields.length > 0 || title === null || tagline === null || rawPrice === null || description === null) {
    return {
      ok: false,
      missingFields,
      partialFields: {
        title,
        tagline,
        price: rawPrice ? normalizePrice(rawPrice).display : null,
        description,
      },
    };
  }

  const parsedPrice = normalizePrice(rawPrice);
  const contentHash = computeListingContentHash({
    title,
    tagline,
    priceCanonical: parsedPrice.canonical,
    description,
  });

  return {
    ok: true,
    listing: {
      title,
      tagline,
      priceDisplay: parsedPrice.display,
      priceCanonical: parsedPrice.canonical,
      description,
      contentHash,
    },
  };
}
