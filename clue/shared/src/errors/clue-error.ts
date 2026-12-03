/**
 * Standardized error class and serialization model for CLUE.
 *
 * NOTE: Internal stack traces are intentionally excluded from the public
 * serialized model (SerializedClueError) to maintain clean security boundaries.
 */

import { asTimestamp, type CorrelationId, type Timestamp } from '../types/identifiers.js';
import { ErrorCode, type ErrorCategory } from './error-codes.js';

export interface SerializedClueError {
  readonly code: string;
  readonly message: string;
  readonly category: ErrorCategory;
  readonly timestamp: Timestamp;
  readonly correlationId?: string | undefined;
  readonly details?: Record<string, unknown> | undefined;
}

export interface ClueErrorOptions {
  code: ErrorCode | string;
  message: string;
  category?: ErrorCategory | undefined;
  correlationId?: CorrelationId | string | undefined;
  details?: Record<string, unknown> | undefined;
  cause?: unknown;
}

export class ClueError extends Error {
  readonly code: string;
  readonly category: ErrorCategory;
  readonly timestamp: Timestamp;
  readonly correlationId?: string | undefined;
  readonly details?: Record<string, unknown> | undefined;

  constructor(options: ClueErrorOptions) {
    super(options.message, { cause: options.cause });
    this.name = 'ClueError';
    this.code = options.code;
    this.category = options.category ?? 'system';
    this.timestamp = asTimestamp(Date.now());
    this.correlationId = options.correlationId;
    this.details = options.details;

    Object.setPrototypeOf(this, new.target.prototype);
  }

  /**
   * Converts this error into a public, safe-to-transmit serializable object.
   * Internal stack traces and un-sanitized causes are strictly omitted.
   */
  toSerializable(): SerializedClueError {
    const serialized: SerializedClueError = {
      code: this.code,
      message: this.message,
      category: this.category,
      timestamp: this.timestamp,
      ...(this.correlationId !== undefined ? { correlationId: this.correlationId } : {}),
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
    return serialized;
  }

  static validation(
    message: string,
    details?: Record<string, unknown> | undefined,
    correlationId?: string | undefined
  ): ClueError {
    return new ClueError({
      code: ErrorCode.VALIDATION_ERROR,
      category: 'validation',
      message,
      details,
      correlationId,
    });
  }

  static contract(
    message: string,
    details?: Record<string, unknown> | undefined,
    correlationId?: string | undefined
  ): ClueError {
    return new ClueError({
      code: ErrorCode.CONTRACT_VIOLATION,
      category: 'contract',
      message,
      details,
      correlationId,
    });
  }

  static lifecycle(
    message: string,
    details?: Record<string, unknown> | undefined,
    correlationId?: string | undefined
  ): ClueError {
    return new ClueError({
      code: ErrorCode.LIFECYCLE_TRANSITION_INVALID,
      category: 'lifecycle',
      message,
      details,
      correlationId,
    });
  }

  static system(
    message: string,
    details?: Record<string, unknown> | undefined,
    correlationId?: string | undefined
  ): ClueError {
    return new ClueError({
      code: ErrorCode.INTERNAL_ERROR,
      category: 'system',
      message,
      details,
      correlationId,
    });
  }
}
