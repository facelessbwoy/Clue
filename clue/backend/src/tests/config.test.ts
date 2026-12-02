/**
 * Unit tests for Configuration loading, schema validation, and sensitive data redaction.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ClueError, ErrorCode } from '@clue/shared';
import { loadConfig } from '../core/configuration/config-loader.js';
import { redactSensitiveData } from '../core/logging/logger.js';

describe('Configuration & Logging Infrastructure', () => {
  it('loads valid configuration with sensible defaults', () => {
    const config = loadConfig({ env: {} });

    assert.equal(config.appName, 'clue-backend');
    assert.equal(config.version, '0.1.0');
    assert.equal(config.environment, 'development');
    assert.equal(config.host, '0.0.0.0');
    assert.equal(config.port, 3000);
    assert.equal(config.logLevel, 'info');
    assert.equal(config.runtime.gracefulShutdownTimeoutMs, 5000);
  });

  it('overrides defaults with provided options', () => {
    const config = loadConfig({
      env: {},
      overrides: {
        appName: 'custom-clue',
        port: 8080,
        environment: 'production',
        logLevel: 'debug',
      },
    });

    assert.equal(config.appName, 'custom-clue');
    assert.equal(config.port, 8080);
    assert.equal(config.environment, 'production');
    assert.equal(config.logLevel, 'debug');
  });

  it('rejects invalid configuration values with ClueError', () => {
    // Port out of allowed range
    assert.throws(
      () => loadConfig({ overrides: { port: 99999 } }),
      (err: unknown) =>
        err instanceof ClueError && (err as ClueError).code === ErrorCode.VALIDATION_ERROR
    );

    // Invalid environment
    assert.throws(
      () => loadConfig({ overrides: { environment: 'invalid-env' as any } }),
      (err: unknown) =>
        err instanceof ClueError && (err as ClueError).code === ErrorCode.VALIDATION_ERROR
    );

    // Invalid semver
    assert.throws(
      () => loadConfig({ overrides: { version: '1.0' } }),
      (err: unknown) =>
        err instanceof ClueError && (err as ClueError).code === ErrorCode.VALIDATION_ERROR
    );
  });

  it('extracts values from environment variables', () => {
    const mockEnv = {
      CLUE_APP_NAME: 'env-clue',
      NODE_ENV: 'test',
      PORT: '4000',
      LOG_LEVEL: 'warn',
    };

    const config = loadConfig({ env: mockEnv });

    assert.equal(config.appName, 'env-clue');
    assert.equal(config.environment, 'test');
    assert.equal(config.port, 4000);
    assert.equal(config.logLevel, 'warn');
  });

  it('redacts sensitive keys from log entries', () => {
    const rawData = {
      username: 'agent-01',
      password: 'super-secret-password',
      apiKey: 'sk-1234567890abcdef',
      nested: {
        token: 'bearer-token-val',
        publicInfo: 'safe',
      },
      headers: {
        authorization: 'Bearer secret_xyz',
      },
    };

    const redacted = redactSensitiveData(rawData) as any;

    assert.equal(redacted.username, 'agent-01');
    assert.equal(redacted.password, '[REDACTED]');
    assert.equal(redacted.apiKey, '[REDACTED]');
    assert.equal(redacted.nested.token, '[REDACTED]');
    assert.equal(redacted.nested.publicInfo, 'safe');
    assert.equal(redacted.headers.authorization, '[REDACTED]');
  });
});
