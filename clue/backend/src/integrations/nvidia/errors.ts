import type { ProviderErrorCode } from '../../providers/errors.js';

/** Classify structured statuses/codes only; never return native messages or payloads. */
export function classifyError(error: unknown): ProviderErrorCode {
  try {
    const e = error as { status?: unknown; code?: unknown } | null;
    if (e?.code === 'TIMEOUT' || e?.code === 'ETIMEDOUT') return 'PROVIDER_TIMEOUT';
    if (e?.code === 'ABORTED' || e?.code === 'INVALID_REQUEST') return 'PROVIDER_REQUEST_ERROR';
    if (e?.code === 'INVALID_RESPONSE') return 'PROVIDER_RESPONSE_ERROR';
    if (e?.status === 401 || e?.status === 403) return 'PROVIDER_AUTH_ERROR';
    if (e?.status === 429) return 'PROVIDER_RATE_LIMIT';
    if (e?.status === 404) return 'PROVIDER_MODEL_ERROR';
    if (typeof e?.status === 'number' && e.status >= 500) return 'PROVIDER_UNAVAILABLE';
    if (typeof e?.status === 'number' && e.status >= 400) return 'PROVIDER_REQUEST_ERROR';
    return 'PROVIDER_UNKNOWN_ERROR';
  } catch { return 'PROVIDER_UNKNOWN_ERROR'; }
}
