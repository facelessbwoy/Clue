export const DEFAULT_TIMEOUT_MS = 30_000;

/** Owns an abort controller until the entire response body has been consumed. */
export function requestScope(timeoutMs: number, signal?: AbortSignal): { signal: AbortSignal; close: () => void; failure: () => { code: string } } {
  const controller = new AbortController();
  let reason = 'ABORTED';
  const abort = () => { reason = 'ABORTED'; controller.abort(); };
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => { reason = 'TIMEOUT'; controller.abort(); }, timeoutMs);
  return { signal: controller.signal, close: () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); }, failure: () => ({ code: reason }) };
}
export async function jsonRequest(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<unknown> {
  const scope = requestScope(DEFAULT_TIMEOUT_MS, signal);
  try {
    const response = await fetch(url, { headers, signal: scope.signal, redirect: 'error' });
    if (!response.ok) throw { status: response.status };
    try { return await response.json(); } catch { throw { code: 'INVALID_RESPONSE' }; }
  } catch (error) {
    if (scope.signal.aborted) throw scope.failure();
    throw error;
  } finally { scope.close(); }
}
