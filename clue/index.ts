/**
 * CLUE Platform - Application Composition Entry Point
 *
 * This entry point acts strictly as the top-level composition root for the CLUE
 * modular platform. Subsystems (@clue/frontend, @clue/backend, @clue/shared) are
 * integrated exclusively through explicit shared contracts.
 */

import {
  type ModuleMetadata,
  type ModuleRegistration,
  type LifecycleContract,
  type LifecycleState,
  type SystemHealthReport,
  type HealthReporterContract,
} from '@clue/shared';
import { BACKEND_MODULE_METADATA, BackendRuntime } from '@clue/backend';
import { FRONTEND_MODULE_METADATA, FrontendRuntime } from '@clue/frontend';

export interface PlatformCompositionContext {
  readonly name: string;
  readonly version: string;
  readonly state: LifecycleState;
  readonly modules: ReadonlyArray<ModuleMetadata>;
}

export class CluePlatformComposition implements LifecycleContract, HealthReporterContract {
  private state: LifecycleState = 'uninitialized';
  private readonly backend = new BackendRuntime();
  private readonly frontend = new FrontendRuntime();
  private readonly registeredModules: ModuleRegistration[] = [];

  constructor() {
    const now = Date.now();
    this.registeredModules.push({
      metadata: BACKEND_MODULE_METADATA,
      registeredAt: now,
      status: 'registered',
    });
    this.registeredModules.push({
      metadata: FRONTEND_MODULE_METADATA,
      registeredAt: now,
      status: 'registered',
    });
  }

  async init(): Promise<void> {
    this.state = 'initializing';
    await this.backend.init();
    await this.frontend.init();
    this.state = 'initialized';
  }

  async start(): Promise<void> {
    this.state = 'starting';
    await this.backend.start();
    await this.frontend.start();
    this.state = 'running';
  }

  async stop(): Promise<void> {
    this.state = 'stopping';
    await this.frontend.stop();
    await this.backend.stop();
    this.state = 'stopped';
  }

  getState(): LifecycleState {
    return this.state;
  }

  getContext(): PlatformCompositionContext {
    return {
      name: 'clue',
      version: '0.1.0',
      state: this.state,
      modules: this.registeredModules.map((m) => m.metadata),
    };
  }

  async check(): Promise<SystemHealthReport> {
    const backendHealth = await this.backend.check();
    const frontendHealth = await this.frontend.check();
    const isHealthy =
      backendHealth.status === 'healthy' && frontendHealth.status === 'healthy';

    return {
      status: isHealthy ? 'healthy' : 'degraded',
      timestamp: Date.now(),
      uptimeSeconds: backendHealth.uptimeSeconds,
      components: {
        ...backendHealth.components,
        ...frontendHealth.components,
      },
    };
  }
}

export function createPlatform(): CluePlatformComposition {
  return new CluePlatformComposition();
}

// Composition initialization check when executed directly
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  const platform = createPlatform();
  const ctx = platform.getContext();
  console.log(
    `[CLUE] Platform initialized: ${ctx.name} v${ctx.version} (${ctx.modules.length} modules registered)`
  );
}
