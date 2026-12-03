/**
 * Structured logger implementation with sensitive data redaction for CLUE.
 */

import { asTimestamp, ClueError, type SerializedClueError } from '@clue/shared';
import { type LogLevel, shouldLog } from './log-level.js';

export interface LogEntry {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly component: string;
  readonly message: string;
  readonly correlationId?: string | undefined;
  readonly details?: Record<string, unknown> | undefined;
  readonly error?: SerializedClueError | undefined;
}

export type LogWriter = (entry: LogEntry) => void;

export interface ILogger {
  debug(message: string, details?: Record<string, unknown>, correlationId?: string): void;
  info(message: string, details?: Record<string, unknown>, correlationId?: string): void;
  warn(message: string, details?: Record<string, unknown>, correlationId?: string): void;
  error(message: string, error?: unknown, details?: Record<string, unknown>, correlationId?: string): void;
  child(component: string, correlationId?: string): ILogger;
}

const SENSITIVE_KEY_PATTERNS = [
  /pass(?:word)?/i,
  /secret/i,
  /token/i,
  /api[_-]?key/i,
  /auth(?:orization)?/i,
  /cookie/i,
  /credential/i,
  /private[_-]?key/i,
];

export function redactSensitiveData(obj: unknown, depth = 0): unknown {
  if (depth > 5) return '[MAX_DEPTH]';
  if (obj === null || obj === undefined) return obj;
  if (typeof obj !== 'object') return obj;

  if (Array.isArray(obj)) {
    return obj.map((item) => redactSensitiveData(item, depth + 1));
  }

  const record = obj as Record<string, unknown>;
  const redacted: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(record)) {
    const isSensitive = SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key));
    if (isSensitive) {
      redacted[key] = '[REDACTED]';
    } else if (typeof val === 'object' && val !== null) {
      redacted[key] = redactSensitiveData(val, depth + 1);
    } else {
      redacted[key] = val;
    }
  }

  return redacted;
}

export class Logger implements ILogger {
  private readonly component: string;
  private readonly minLevel: LogLevel;
  private readonly defaultCorrelationId?: string | undefined;
  private readonly writer: LogWriter;

  constructor(
    component: string,
    minLevel: LogLevel = 'info',
    defaultCorrelationId?: string | undefined,
    writer?: LogWriter | undefined
  ) {
    this.component = component;
    this.minLevel = minLevel;
    this.defaultCorrelationId = defaultCorrelationId;
    this.writer = writer ?? this.defaultConsoleWriter;
  }

  debug(message: string, details?: Record<string, unknown>, correlationId?: string): void {
    this.log('debug', message, details, undefined, correlationId);
  }

  info(message: string, details?: Record<string, unknown>, correlationId?: string): void {
    this.log('info', message, details, undefined, correlationId);
  }

  warn(message: string, details?: Record<string, unknown>, correlationId?: string): void {
    this.log('warn', message, details, undefined, correlationId);
  }

  error(
    message: string,
    err?: unknown,
    details?: Record<string, unknown>,
    correlationId?: string
  ): void {
    let serializedError: SerializedClueError | undefined;

    if (err instanceof ClueError) {
      serializedError = err.toSerializable();
    } else if (err instanceof Error) {
      serializedError = {
        code: 'CLUE_INTERNAL_ERROR',
        message: err.message,
        category: 'system',
        timestamp: asTimestamp(Date.now()),
        ...(correlationId ? { correlationId } : {}),
      };
    } else if (err !== undefined) {
      serializedError = {
        code: 'CLUE_INTERNAL_ERROR',
        message: String(err),
        category: 'system',
        timestamp: asTimestamp(Date.now()),
        ...(correlationId ? { correlationId } : {}),
      };
    }

    this.log('error', message, details, serializedError, correlationId);
  }

  child(subComponent: string, correlationId?: string): ILogger {
    const combinedComponent = `${this.component}:${subComponent}`;
    const effectiveCorrelationId = correlationId ?? this.defaultCorrelationId;
    return new Logger(combinedComponent, this.minLevel, effectiveCorrelationId, this.writer);
  }

  private log(
    level: LogLevel,
    message: string,
    details?: Record<string, unknown>,
    error?: SerializedClueError,
    correlationId?: string
  ): void {
    if (!shouldLog(this.minLevel, level)) {
      return;
    }

    const effectiveCorrelationId = correlationId ?? this.defaultCorrelationId;
    const cleanDetails = details
      ? (redactSensitiveData(details) as Record<string, unknown>)
      : undefined;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      component: this.component,
      message,
      ...(effectiveCorrelationId ? { correlationId: effectiveCorrelationId } : {}),
      ...(cleanDetails ? { details: cleanDetails } : {}),
      ...(error ? { error } : {}),
    };

    this.writer(entry);
  }

  private defaultConsoleWriter(entry: LogEntry): void {
    const formatted = JSON.stringify(entry);
    switch (entry.level) {
      case 'error':
        console.error(formatted);
        break;
      case 'warn':
        console.warn(formatted);
        break;
      case 'debug':
        console.debug(formatted);
        break;
      case 'info':
      default:
        console.log(formatted);
        break;
    }
  }
}

/**
 * A type-safe NoOpLogger for environments or modules where logging is omitted or mocked.
 */
export class NoOpLogger implements ILogger {
  debug(_message: string, _details?: Record<string, unknown>, _correlationId?: string): void {}
  info(_message: string, _details?: Record<string, unknown>, _correlationId?: string): void {}
  warn(_message: string, _details?: Record<string, unknown>, _correlationId?: string): void {}
  error(_message: string, _error?: unknown, _details?: Record<string, unknown>, _correlationId?: string): void {}
  child(_component: string, _correlationId?: string): ILogger {
    return this;
  }
}
