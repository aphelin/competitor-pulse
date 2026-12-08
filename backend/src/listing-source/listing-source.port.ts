import {
  CanonicalListing,
  PartialListingFields,
  RequiredListingField,
} from '../domain/listing-normalizer';

export type FetchListingResult =
  | {
      readonly kind: 'OK';
      readonly listing: CanonicalListing;
      readonly httpStatus: number;
      readonly latencyMs: number;
    }
  | {
      readonly kind: 'INCOMPLETE';
      readonly missingFields: readonly RequiredListingField[];
      readonly partialFields: PartialListingFields;
      readonly httpStatus: number;
      readonly latencyMs: number;
    }
  | {
      readonly kind: 'NOT_FOUND';
      readonly httpStatus: number;
      readonly latencyMs: number;
    }
  | {
      readonly kind: 'RATE_LIMITED';
      readonly retryAfterMs: number;
      readonly httpStatus: number;
      readonly latencyMs: number;
    }
  | {
      readonly kind: 'ERROR';
      readonly httpStatus: number | null;
      readonly message: string;
      readonly latencyMs: number;
    }
  | {
      readonly kind: 'TIMEOUT';
      readonly message: string;
      readonly latencyMs: number;
    };

export interface ListingSourcePort {
  fetchListing(competitorId: string): Promise<FetchListingResult>;
}
