import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { DOMAIN_CONSTANTS, HTTP_STATUS } from '../common/constants';
import { extractErrorMessage, isAbortOrTimeoutError } from '../common/error-utils';
import { readBoundedResponseText } from '../common/http-body';
import { stripTrailingSlashes } from '../common/url-utils';
import { AppConfigService } from '../config/app-config.service';
import { normalizeListing } from '../domain/listing-normalizer';
import { FetchListingResult, ListingSourcePort } from './listing-source.port';
import { parseRetryAfterMs } from './retry-after.parser';

@Injectable()
export class ListingSourceClient implements ListingSourcePort {
  constructor(
    private readonly config: AppConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ListingSourceClient.name);
  }

  private buildValidatedListingUrl(competitorId: string): string | null {
    if (
      competitorId.length > DOMAIN_CONSTANTS.COMPETITOR_ID_MAX_LENGTH ||
      !DOMAIN_CONSTANTS.COMPETITOR_ID_PATTERN.test(competitorId)
    ) {
      return null;
    }

    const baseUrl = new URL(this.config.listingSourceBaseUrl);
    const targetUrl = new URL(
      `${this.config.listingSourceBaseUrl}/listings/${encodeURIComponent(competitorId)}`,
    );
    const expectedPrefix = `${stripTrailingSlashes(baseUrl.pathname)}/listings/`;
    if (targetUrl.origin !== baseUrl.origin || !targetUrl.pathname.startsWith(expectedPrefix)) {
      return null;
    }
    return targetUrl.toString();
  }

  private createTimeoutResult(
    competitorId: string,
    latencyMs: number,
    phase: 'request' | 'body',
  ): FetchListingResult {
    this.logger.warn(
      { competitorId, latencyMs, timeoutMs: this.config.listingSourceTimeoutMs, phase },
      'Listing source request timed out',
    );
    return {
      kind: 'TIMEOUT',
      message: `Timed out after ${this.config.listingSourceTimeoutMs}ms`,
      latencyMs,
    };
  }

  private async handleOkResponse(
    competitorId: string,
    response: Response,
    signal: AbortSignal,
    elapsedMs: () => number,
  ): Promise<FetchListingResult> {
    let rawJson: unknown;
    try {
      const bodyText = await readBoundedResponseText(
        response,
        DOMAIN_CONSTANTS.MAX_HTTP_RESPONSE_BYTES,
      );
      rawJson = JSON.parse(bodyText);
    } catch (error: unknown) {
      const latencyMs = elapsedMs();
      if (isAbortOrTimeoutError(error, signal)) {
        return this.createTimeoutResult(competitorId, latencyMs, 'body');
      }

      const message = extractErrorMessage(error, 'Malformed JSON response');
      this.logger.warn(
        { competitorId, latencyMs, err: message },
        'Listing source returned invalid JSON',
      );
      return {
        kind: 'ERROR',
        httpStatus: response.status,
        message: `Invalid JSON body: ${message}`,
        latencyMs,
      };
    }

    const latencyMs = elapsedMs();
    const normalized = normalizeListing(rawJson);
    if (!normalized.ok) {
      this.logger.info(
        { competitorId, missingFields: normalized.missingFields, latencyMs },
        'Listing source returned incomplete listing',
      );
      return {
        kind: 'INCOMPLETE',
        missingFields: normalized.missingFields,
        partialFields: normalized.partialFields,
        httpStatus: response.status,
        latencyMs,
      };
    }

    return {
      kind: 'OK',
      listing: normalized.listing,
      httpStatus: response.status,
      latencyMs,
    };
  }

  async fetchListing(competitorId: string): Promise<FetchListingResult> {
    const validatedUrl = this.buildValidatedListingUrl(competitorId);
    if (!validatedUrl) {
      return {
        kind: 'ERROR',
        httpStatus: null,
        message: 'Invalid competitor identifier or URL boundary violation',
        latencyMs: 0,
      };
    }

    const startedAt = Date.now();
    const elapsedMs = (): number => Math.max(0, Date.now() - startedAt);
    const signal = AbortSignal.timeout(this.config.listingSourceTimeoutMs);

    let response: Response;
    try {
      response = await fetch(validatedUrl, {
        method: 'GET',
        headers: { accept: 'application/json' },
        redirect: 'manual',
        signal,
      });
    } catch (error: unknown) {
      const latencyMs = elapsedMs();
      if (isAbortOrTimeoutError(error, signal)) {
        return this.createTimeoutResult(competitorId, latencyMs, 'request');
      }

      const message = extractErrorMessage(error, 'Unknown network error');
      this.logger.warn({ competitorId, latencyMs, err: message }, 'Listing source network failure');
      return {
        kind: 'ERROR',
        httpStatus: null,
        message,
        latencyMs,
      };
    }

    if (response.status === HTTP_STATUS.TOO_MANY_REQUESTS) {
      const latencyMs = elapsedMs();
      const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
      await response.body?.cancel().catch(() => undefined);
      this.logger.warn({ competitorId, retryAfterMs, latencyMs }, 'Listing source returned 429');
      return { kind: 'RATE_LIMITED', retryAfterMs, httpStatus: response.status, latencyMs };
    }

    if (response.status === HTTP_STATUS.NOT_FOUND) {
      const latencyMs = elapsedMs();
      await response.body?.cancel().catch(() => undefined);
      return { kind: 'NOT_FOUND', httpStatus: response.status, latencyMs };
    }

    if (response.status !== HTTP_STATUS.OK) {
      const latencyMs = elapsedMs();
      await response.body?.cancel().catch(() => undefined);
      const message = `HTTP ${response.status} ${response.statusText}`.trim();
      this.logger.warn(
        { competitorId, httpStatus: response.status, latencyMs },
        'Listing source non-200 status',
      );
      return { kind: 'ERROR', httpStatus: response.status, message, latencyMs };
    }

    return this.handleOkResponse(competitorId, response, signal, elapsedMs);
  }
}
