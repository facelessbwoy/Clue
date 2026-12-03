import { ClueError, type ErrorCategory } from '@clue/shared';

export type ProviderErrorKind =
  | 'invalid_manifest' | 'invalid_configuration' | 'initialization_failed'
  | 'discovery_failed' | 'model_not_found' | 'unavailable' | 'disposal_failed';

/** Callers must avoid putting credentials, raw provider responses or causes in details/message. */
export class ProviderError extends ClueError {
  readonly kind: ProviderErrorKind;
  readonly providerId?: string | undefined;

  constructor(options: {
    kind: ProviderErrorKind;
    message: string;
    providerId?: string | undefined;
    details?: Record<string, unknown> | undefined;
    cause?: unknown;
  }) {
    const category: ErrorCategory = options.kind === 'invalid_manifest' || options.kind === 'invalid_configuration'
      ? 'validation' : options.kind === 'model_not_found' ? 'contract' : 'system';
    super({
      code: `CLUE_PROVIDER_${options.kind.toUpperCase()}`,
      category,
      message: options.message,
      details: { ...options.details, ...(options.providerId ? { providerId: options.providerId } : {}) },
      cause: options.cause,
    });
    this.name = 'ProviderError';
    this.kind = options.kind;
    this.providerId = options.providerId;
  }
}
