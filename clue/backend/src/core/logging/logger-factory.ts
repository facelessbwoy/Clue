/**
 * Factory for creating configured loggers.
 */

import type { LogLevel } from './log-level.js';
import { Logger, type ILogger, type LogWriter } from './logger.js';

export class LoggerFactory {
  private static defaultLevel: LogLevel = 'info';
  private static customWriter?: LogWriter | undefined;

  static configure(level: LogLevel, writer?: LogWriter | undefined): void {
    this.defaultLevel = level;
    this.customWriter = writer;
  }

  static create(component: string, level?: LogLevel | undefined): ILogger {
    return new Logger(component, level ?? this.defaultLevel, undefined, this.customWriter);
  }
}
