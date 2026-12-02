/**
 * @clue/backend
 *
 * Backend application host, DI container, module manager, event infrastructure,
 * configuration, logging, and lifecycle foundation for CLUE.
 */

import {
  type ModuleMetadata,
  type LifecycleContract,
  type LifecycleState,
  type SystemHealthReport,
  type HealthReporterContract,
  asModuleId,
  asSemVer,
} from '@clue/shared';
import {
  createApplicationHost,
  type ApplicationHost,
  type BootstrapOptions,
} from './app/bootstrap/bootstrap.js';

export const BACKEND_MODULE_METADATA: ModuleMetadata = {
  id: asModuleId('backend.core'),
  name: '@clue/backend',
  version: asSemVer('0.1.0'),
  kind: 'backend',
  description: 'Core backend runtime and service orchestrator for CLUE',
  capabilities: [
    {
      name: 'service-orchestration',
      version: '0.1.0',
      description: 'Coordinates backend services, container, and lifecycle transitions',
    },
    {
      name: 'event-bus',
      version: '0.1.0',
      description: 'Typed internal event bus with error isolation',
    },
    {
      name: 'dependency-injection',
      version: '0.1.0',
      description: 'Type-safe DI container with circular resolution detection',
    },
  ],
  dependencies: ['@clue/shared'],
};

export class BackendRuntime implements LifecycleContract, HealthReporterContract {
  private readonly host: ApplicationHost;
  private isInitialized = false;

  constructor(options?: BootstrapOptions) {
    this.host = createApplicationHost(options);
  }

  async init(): Promise<void> {
    this.isInitialized = true;
  }

  async start(): Promise<void> {
    this.isInitialized = true;
    await this.host.start();
  }

  async stop(): Promise<void> {
    await this.host.stop();
  }

  getState(): LifecycleState {
    if (!this.isInitialized && this.host.lifecycle.getState() === 'CREATED') {
      return 'uninitialized';
    }

    const appState = this.host.lifecycle.getState();
    switch (appState) {
      case 'READY':
        return 'running';
      case 'STOPPED':
        return 'stopped';
      case 'INITIALIZING':
        return 'initializing';
      case 'STOPPING':
        return 'stopping';
      case 'FAILED':
        return 'failed';
      case 'CREATED':
      default:
        return 'initialized';
    }
  }

  async check(): Promise<SystemHealthReport> {
    return this.host.checkHealth();
  }

  getHost(): ApplicationHost {
    return this.host;
  }
}

// Subsystem exports
export * from './core/configuration/index.js';
export * from './core/logging/index.js';
export * from './core/container/index.js';
export * from './core/events/index.js';
export * from './core/registry/index.js';
export * from './core/modules/index.js';
export * from './app/lifecycle/index.js';
export * from './app/shutdown/index.js';
export * from './app/bootstrap/index.js';
export * from './api/index.js';
