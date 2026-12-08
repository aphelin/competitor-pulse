import { DOMAIN_CONSTANTS, HTTP_STATUS } from '../common/constants';
import { extractErrorMessage, isAbortOrTimeoutError } from '../common/error-utils';
import { readBoundedResponseText } from '../common/http-body';
import { LlmProviderError } from './llm-provider.interface';

export async function postLlmJson(params: {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  signal: AbortSignal;
  providerName: string;
}): Promise<{ data: unknown; latencyMs: number }> {
  const startedAt = Date.now();
  const elapsedMs = (): number => Math.max(0, Date.now() - startedAt);
  let response: Response;

  try {
    response = await fetch(params.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...params.headers,
      },
      body: JSON.stringify(params.body),
      redirect: 'manual',
      signal: params.signal,
    });
  } catch (error: unknown) {
    const message = extractErrorMessage(error, 'Network error');
    throw new LlmProviderError(`${params.providerName} request failed: ${message}`, {
      transient: true,
    });
  }

  if (!response.ok) {
    // Drain/cancel body without embedding raw upstream bodies (which may echo API keys on 401/403)
    await response.body?.cancel().catch(() => undefined);
    const isTransient =
      response.status === HTTP_STATUS.TOO_MANY_REQUESTS ||
      response.status >= HTTP_STATUS.SERVER_ERROR_MIN;
    throw new LlmProviderError(`${params.providerName} HTTP ${response.status}`, {
      transient: isTransient,
      httpStatus: response.status,
    });
  }

  try {
    const bodyText = await readBoundedResponseText(
      response,
      DOMAIN_CONSTANTS.MAX_HTTP_RESPONSE_BYTES,
    );
    const data: unknown = JSON.parse(bodyText);
    return { data, latencyMs: elapsedMs() };
  } catch (error: unknown) {
    if (isAbortOrTimeoutError(error, params.signal)) {
      throw new LlmProviderError(`${params.providerName} response timed out`, {
        transient: true,
        httpStatus: response.status,
      });
    }
    throw new LlmProviderError(`${params.providerName} returned invalid JSON`, {
      transient: true,
      httpStatus: response.status,
    });
  }
}
