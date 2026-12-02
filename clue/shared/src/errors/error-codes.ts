/**
 * Standardized error codes and categories for the CLUE platform.
 */

export const ErrorCode = {
  // Validation errors
  VALIDATION_ERROR: 'CLUE_VALIDATION_ERROR',
  SCHEMA_MISMATCH: 'CLUE_SCHEMA_MISMATCH',

  // Contract errors
  CONTRACT_VIOLATION: 'CLUE_CONTRACT_VIOLATION',
  MODULE_NOT_FOUND: 'CLUE_MODULE_NOT_FOUND',
  MODULE_ALREADY_REGISTERED: 'CLUE_MODULE_ALREADY_REGISTERED',

  // Lifecycle errors
  LIFECYCLE_TRANSITION_INVALID: 'CLUE_LIFECYCLE_TRANSITION_INVALID',
  INITIALIZATION_FAILED: 'CLUE_INITIALIZATION_FAILED',
  SHUTDOWN_FAILED: 'CLUE_SHUTDOWN_FAILED',

  // System & Boundary errors
  INTERNAL_ERROR: 'CLUE_INTERNAL_ERROR',
  TIMEOUT: 'CLUE_TIMEOUT',
  UNAUTHORIZED: 'CLUE_UNAUTHORIZED',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export type ErrorCategory =
  | 'validation'
  | 'contract'
  | 'lifecycle'
  | 'system'
  | 'network'
  | 'authorization';
