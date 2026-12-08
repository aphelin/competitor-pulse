export function extractErrorMessage(error: unknown, fallback = 'Unknown error'): string {
  if (typeof error === 'string' && error.trim().length > 0) {
    return error.trim();
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const maybeMessage = (error as { message?: unknown }).message;
    if (typeof maybeMessage === 'string' && maybeMessage.length > 0) {
      return maybeMessage;
    }
  }
  return fallback;
}

export function isAbortOrTimeoutError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true;
  }
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const maybeName = 'name' in error ? (error as { name?: unknown }).name : undefined;
  const name = typeof maybeName === 'string' ? maybeName : '';
  const message = extractErrorMessage(error, '').toLowerCase();
  return (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    message.includes('timeout') ||
    message.includes('aborted')
  );
}
