import { ClueError, type ErrorCategory, type SerializedClueError } from '@clue/shared';

export type ProviderErrorKind =
  | 'invalid_manifest' | 'invalid_configuration' | 'initialization_failed'
  | 'discovery_failed' | 'model_not_found' | 'unavailable' | 'disposal_failed';
export type ProviderErrorCode =
  | 'PROVIDER_AUTH_ERROR' | 'PROVIDER_CONFIG_ERROR' | 'PROVIDER_RATE_LIMIT'
  | 'PROVIDER_UNAVAILABLE' | 'PROVIDER_MODEL_ERROR' | 'PROVIDER_REQUEST_ERROR'
  | 'PROVIDER_TIMEOUT' | 'PROVIDER_RESPONSE_ERROR' | 'PROVIDER_UNKNOWN_ERROR';
export type ProviderErrorAdapter = (error: unknown) => ProviderErrorCode;

export interface NormalizedProviderError extends SerializedClueError {
  readonly providerId: string;
  readonly retryable: boolean;
  readonly recovery?: string | undefined;
}

const publicErrors: Record<ProviderErrorCode, { message: string; category: ErrorCategory; retryable: boolean; recovery: string }> = {
  PROVIDER_AUTH_ERROR: { message: 'Provider authentication failed.', category: 'authorization', retryable: false, recovery: 'Check provider credentials and configuration.' },
  PROVIDER_CONFIG_ERROR: { message: 'Provider configuration is invalid.', category: 'validation', retryable: false, recovery: 'Check provider configuration.' },
  PROVIDER_RATE_LIMIT: { message: 'Provider rate limit reached.', category: 'network', retryable: true, recovery: 'Wait before retrying.' },
  PROVIDER_UNAVAILABLE: { message: 'Provider is unavailable.', category: 'network', retryable: true, recovery: 'Try again later.' },
  PROVIDER_MODEL_ERROR: { message: 'Provider model is unavailable.', category: 'contract', retryable: false, recovery: 'Select an available model.' },
  PROVIDER_REQUEST_ERROR: { message: 'Provider request failed.', category: 'contract', retryable: false, recovery: 'Check the request and try again.' },
  PROVIDER_TIMEOUT: { message: 'Provider request timed out.', category: 'network', retryable: true, recovery: 'Try again later.' },
  PROVIDER_RESPONSE_ERROR: { message: 'Provider returned an invalid response.', category: 'network', retryable: false, recovery: 'Try again later.' },
  PROVIDER_UNKNOWN_ERROR: { message: 'Provider operation failed.', category: 'system', retryable: false, recovery: 'Try again or contact support.' },
};
const legacy: Record<ProviderErrorKind, { code: string; category: ErrorCategory; message: string }> = {
  invalid_manifest: { code: 'CLUE_PROVIDER_INVALID_MANIFEST', category: 'validation', message: 'Invalid provider manifest or logo.' },
  invalid_configuration: { code: 'CLUE_PROVIDER_INVALID_CONFIGURATION', category: 'validation', message: 'Provider configuration is invalid.' },
  initialization_failed: { code: 'CLUE_PROVIDER_INITIALIZATION_FAILED', category: 'system', message: 'Provider initialization failed.' },
  discovery_failed: { code: 'CLUE_PROVIDER_DISCOVERY_FAILED', category: 'system', message: 'Provider discovery failed.' },
  model_not_found: { code: 'CLUE_PROVIDER_MODEL_NOT_FOUND', category: 'contract', message: 'Provider model not found.' },
  unavailable: { code: 'CLUE_PROVIDER_UNAVAILABLE', category: 'system', message: 'Provider is unavailable.' },
  disposal_failed: { code: 'CLUE_PROVIDER_DISPOSAL_FAILED', category: 'system', message: 'Provider disposal failed.' },
};

/** Only core-owned messages and metadata are public. Arbitrary legacy message/details are ignored. */
export class ProviderError extends ClueError {
  readonly kind: ProviderErrorKind;
  readonly field?: 'logo' | 'credentials' | undefined;
  readonly providerId?: string | undefined;
  readonly retryable: boolean;
  readonly recovery?: string | undefined;
  readonly #safe: { code: string; message: string; category: ErrorCategory; providerId?: string | undefined; retryable: boolean; recovery?: string | undefined; correlationId?: string | undefined };
  constructor(options: {
    kind: ProviderErrorKind; message?: string | undefined; providerId?: string | undefined;
    details?: Record<string, unknown> | undefined; cause?: unknown; correlationId?: string | undefined;
    normalizedCode?: ProviderErrorCode | undefined; field?: 'logo' | 'credentials' | undefined;
  }) {
    const normalized = options.normalizedCode && Object.hasOwn(publicErrors, options.normalizedCode)
      ? publicErrors[options.normalizedCode] : undefined;
    const fallback = legacy[options.kind];
    const providerId = options.providerId && /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(options.providerId) && options.providerId.length <= 80 ? options.providerId : undefined;
    // Correlation IDs are opaque UUIDs, not arbitrary provider strings.
    const correlationId = options.correlationId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(options.correlationId) ? options.correlationId : undefined;
    const message = normalized?.message ?? (options.kind === 'invalid_manifest' && options.field === 'logo'
      ? 'Invalid provider logo. Use HTTPS or an existing image inside the provider assets directory.'
      : options.kind === 'invalid_configuration' && options.field === 'credentials'
        ? 'Provider credentials are missing or invalid. Check the required API key.' : fallback.message);
    const retryable = normalized?.retryable ?? false;
    const recovery = normalized?.recovery ?? (options.kind === 'invalid_configuration' ? 'Check provider configuration.' : undefined);
    super({ code: normalized ? options.normalizedCode! : fallback.code, category: normalized?.category ?? fallback.category,
      message, correlationId,
      details: { ...(providerId ? { providerId } : {}), retryable, ...(recovery ? { recovery } : {}) } });
    this.name = 'ProviderError';
    this.kind = options.kind;
    this.field = options.field;
    this.providerId = providerId;
    this.retryable = retryable;
    this.recovery = recovery;
    this.#safe = { code: normalized ? options.normalizedCode! : fallback.code, message, category: normalized?.category ?? fallback.category, providerId, retryable, recovery, correlationId };
  }
  override toSerializable(): NormalizedProviderError {
    const safe = this.#safe;
    return { code: safe.code, message: safe.message, category: safe.category, timestamp: this.timestamp,
      providerId: safe.providerId ?? 'unknown', retryable: safe.retryable, ...(safe.recovery ? { recovery: safe.recovery } : {}),
      ...(safe.correlationId ? { correlationId: safe.correlationId } : {}),
      details: { ...(safe.providerId ? { providerId: safe.providerId } : {}), retryable: safe.retryable, ...(safe.recovery ? { recovery: safe.recovery } : {}) } };
  }
}

/** Adapter output is an enum only. Its strings, thrown errors and native payload are never exposed. */
export function normalizeProviderError(error: unknown, providerId: string, adapter?: ProviderErrorAdapter, correlationId?: string): ProviderError {
  let code: ProviderErrorCode = 'PROVIDER_UNKNOWN_ERROR';
  try {
    const classified = adapter?.(error);
    if (typeof classified === 'string' && Object.hasOwn(publicErrors, classified)) code = classified;
  } catch { /* fail closed */ }
  return new ProviderError({ kind: 'unavailable', providerId, normalizedCode: code, correlationId });
}
