/**
 * Health and status reporting contracts for CLUE.
 */

import type { Timestamp } from '../types/identifiers.js';

export type HealthStatus = 'healthy' | 'degraded' | 'unhealthy';

export interface ComponentHealth {
  readonly name: string;
  readonly status: HealthStatus;
  readonly timestamp: Timestamp;
  readonly message?: string | undefined;
  readonly latencyMs?: number | undefined;
}

export interface SystemHealthReport {
  readonly status: HealthStatus;
  readonly timestamp: Timestamp;
  readonly uptimeSeconds: number;
  readonly components: Record<string, ComponentHealth>;
}

export interface HealthReporterContract {
  check(): Promise<SystemHealthReport>;
}
