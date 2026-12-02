/**
 * Configuration schema for the CLUE backend platform using Zod.
 */

import { z } from 'zod';
import { semverRegex } from '@clue/shared';

export const environmentSchema = z.enum(['development', 'production', 'test']);
export type Environment = z.infer<typeof environmentSchema>;

export const logLevelSchema = z.enum(['debug', 'info', 'warn', 'error']);
export type ConfigLogLevel = z.infer<typeof logLevelSchema>;

export const runtimeSettingsSchema = z.object({
  gracefulShutdownTimeoutMs: z.number().int().min(500).max(60000).default(5000),
  enableDetailedHealth: z.boolean().default(true),
});

export const backendConfigSchema = z.object({
  appName: z.string().min(1).default('clue-backend'),
  version: z.string().regex(semverRegex, 'Invalid semantic version').default('0.1.0'),
  environment: environmentSchema.default('development'),
  host: z.string().min(1).default('0.0.0.0'),
  port: z.number().int().min(1024).max(65535).default(3000),
  logLevel: logLevelSchema.default('info'),
  runtime: runtimeSettingsSchema.default({
    gracefulShutdownTimeoutMs: 5000,
    enableDetailedHealth: true,
  }),
});

export type BackendConfig = z.infer<typeof backendConfigSchema>;
export type RuntimeSettings = z.infer<typeof runtimeSettingsSchema>;
