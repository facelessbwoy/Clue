/**
 * Configuration loader with runtime validation for CLUE backend.
 */

import { ClueError, ErrorCode } from '@clue/shared';
import { backendConfigSchema, type BackendConfig } from './config-schema.js';
import { parseEnvironment, type RawEnvironmentVariables } from './environment.js';

export interface ConfigLoaderOptions {
  env?: NodeJS.ProcessEnv | undefined;
  overrides?: Partial<BackendConfig> | undefined;
}

export function loadConfig(options: ConfigLoaderOptions = {}): BackendConfig {
  const rawEnv: RawEnvironmentVariables = parseEnvironment(options.env ?? process.env);

  const candidate: Record<string, unknown> = {
    ...(rawEnv.appName ? { appName: rawEnv.appName } : {}),
    ...(rawEnv.version ? { version: rawEnv.version } : {}),
    ...(rawEnv.environment ? { environment: rawEnv.environment } : {}),
    ...(rawEnv.host ? { host: rawEnv.host } : {}),
    ...(rawEnv.port !== undefined ? { port: rawEnv.port } : {}),
    ...(rawEnv.logLevel ? { logLevel: rawEnv.logLevel } : {}),
    runtime: {
      ...(rawEnv.gracefulShutdownTimeoutMs !== undefined
        ? { gracefulShutdownTimeoutMs: rawEnv.gracefulShutdownTimeoutMs }
        : {}),
    },
    ...(options.overrides ?? {}),
  };

  const parsed = backendConfigSchema.safeParse(candidate);

  if (!parsed.success) {
    const errorDetails: Record<string, unknown> = {};
    for (const issue of parsed.error.issues) {
      const path = issue.path.join('.');
      errorDetails[path] = issue.message;
    }

    throw new ClueError({
      code: ErrorCode.VALIDATION_ERROR,
      category: 'validation',
      message: `Backend configuration validation failed: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ')}`,
      details: errorDetails,
    });
  }

  return parsed.data;
}
