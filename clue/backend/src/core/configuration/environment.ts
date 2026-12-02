/**
 * Environment variable extractor for CLUE backend configuration.
 */

export interface RawEnvironmentVariables {
  appName?: string | undefined;
  version?: string | undefined;
  environment?: string | undefined;
  host?: string | undefined;
  port?: number | undefined;
  logLevel?: string | undefined;
  gracefulShutdownTimeoutMs?: number | undefined;
}

export function parseEnvironment(env: NodeJS.ProcessEnv = process.env): RawEnvironmentVariables {
  const portRaw = env.PORT ?? env.CLUE_PORT;
  const port = portRaw !== undefined ? Number.parseInt(portRaw, 10) : undefined;

  const timeoutRaw = env.CLUE_SHUTDOWN_TIMEOUT_MS;
  const gracefulShutdownTimeoutMs =
    timeoutRaw !== undefined ? Number.parseInt(timeoutRaw, 10) : undefined;

  return {
    appName: env.CLUE_APP_NAME,
    version: env.CLUE_VERSION,
    environment: env.NODE_ENV,
    host: env.HOST ?? env.CLUE_HOST,
    port: Number.isNaN(port) ? undefined : port,
    logLevel: env.LOG_LEVEL?.toLowerCase(),
    gracefulShutdownTimeoutMs: Number.isNaN(gracefulShutdownTimeoutMs)
      ? undefined
      : gracefulShutdownTimeoutMs,
  };
}
