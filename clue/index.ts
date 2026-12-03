/**
 * CLUE Platform - Application Composition Entry Point
 *
 * This entry point acts strictly as the top-level composition root for the CLUE
 * modular platform. Subsystems (@clue/frontend, @clue/backend, @clue/shared) are
 * integrated exclusively through explicit shared contracts.
 */

import {
  type ModuleMetadata,
  type LifecycleContract,
  type LifecycleState,
  type SystemHealthReport,
  type HealthReporterContract,
  asTimestamp,
  ClueError,
  isValidLifecycleTransition,
} from '@clue/shared';
import {
  BACKEND_MODULE_METADATA,
  BackendRuntime,
  BackendTokens,
  type ApplicationHost,
  type IClueModule,
  type ModuleRegistry,
} from '@clue/backend';
import { FRONTEND_MODULE_METADATA, FrontendRuntime } from '@clue/frontend';

export interface PlatformCompositionContext {
  readonly name: string;
  readonly version: string;
  readonly state: LifecycleState;
  readonly modules: ReadonlyArray<ModuleMetadata>;
}

/**
 * The backend core subsystem is the application host that owns the module manager,
 * so this module contributes its metadata to the registry without lifecycle hooks
 * of its own. It makes `backend.core` addressable as a dependency target and
 * subjects its metadata to the shared schema validation.
 */
const backendCoreModule: IClueModule = { metadata: BACKEND_MODULE_METADATA };

/** Adapts the frontend runtime to the backend module lifecycle. */
function createFrontendModule(runtime: FrontendRuntime): IClueModule {
  return {
    metadata: FRONTEND_MODULE_METADATA,
    init: () => runtime.init(),
    activate: () => runtime.start(),
    deactivate: () => runtime.stop(),
  };
}

export class CluePlatformComposition implements LifecycleContract, HealthReporterContract {
  private state: LifecycleState = 'uninitialized';
  private readonly backend = new BackendRuntime();
  private readonly frontend = new FrontendRuntime();
  // Resolved once, while the host container is alive, so the registry stays
  // readable through getContext() after the host has been shut down.
  private readonly registry: ModuleRegistry = this.backend
    .getHost()
    .container.resolve(BackendTokens.Registry);
  private modulesRegistered = false;

  async init(): Promise<void> {
    this.transitionTo('initializing');
    try {
      await this.registerModules();
      await this.backend.init();
    } catch (error) {
      this.transitionTo('failed');
      throw error;
    }
    this.transitionTo('initialized');
  }

  async start(): Promise<void> {
    if (this.state === 'uninitialized') {
      await this.init();
    }

    this.transitionTo('starting');
    try {
      await this.backend.start();
    } catch (error) {
      this.transitionTo('failed');
      throw error;
    }
    this.transitionTo('running');
  }

  async stop(): Promise<void> {
    if (this.state === 'stopped') {
      return;
    }

    this.transitionTo('stopping');
    try {
      await this.backend.stop();
    } catch (error) {
      this.transitionTo('failed');
      throw error;
    }
    this.transitionTo('stopped');
  }

  getState(): LifecycleState {
    return this.state;
  }

  getBackendHost(): ApplicationHost {
    return this.backend.getHost();
  }

  getContext(): PlatformCompositionContext {
    return {
      name: 'clue',
      version: '0.1.0',
      state: this.state,
      modules: this.registry.list().map((registration) => registration.metadata),
    };
  }

  async check(): Promise<SystemHealthReport> {
    const backendHealth = await this.backend.check();
    const frontendHealth = await this.frontend.check();
    const isHealthy =
      backendHealth.status === 'healthy' && frontendHealth.status === 'healthy';

    return {
      status: isHealthy ? 'healthy' : 'degraded',
      timestamp: asTimestamp(Date.now()),
      uptimeSeconds: backendHealth.uptimeSeconds,
      components: {
        ...backendHealth.components,
        ...frontendHealth.components,
      },
    };
  }

  /**
   * Registers the composition modules with the backend host. Registration goes
   * through ModuleRegistry, which validates each metadata object against the
   * shared moduleMetadataSchema and rejects duplicates.
   */
  private async registerModules(): Promise<void> {
    if (this.modulesRegistered) {
      return;
    }

    const moduleManager = this.getBackendHost().moduleManager;
    await moduleManager.registerModule(backendCoreModule);
    await moduleManager.registerModule(createFrontendModule(this.frontend));
    this.modulesRegistered = true;
  }

  private transitionTo(nextState: LifecycleState): void {
    if (!isValidLifecycleTransition(this.state, nextState)) {
      throw ClueError.lifecycle(
        `Invalid platform lifecycle transition from '${this.state}' to '${nextState}'`
      );
    }
    this.state = nextState;
  }
}

export function createPlatform(): CluePlatformComposition {
  return new CluePlatformComposition();
}

/**
 * Runs the platform as a managed development process: registers and validates the
 * modules, starts them through the backend host lifecycle (dependency resolution
 * and rollback included), stays alive without opening any listener, and shuts
 * down cleanly on SIGINT/SIGTERM. A startup failure exits with code 1.
 */
async function runDevelopmentPlatform(): Promise<void> {
  // Keeps the event loop alive without binding a port. Cleared before shutdown.
  const keepAlive = setInterval(() => {}, 60_000);

  let platform: CluePlatformComposition | undefined;
  let shutdownStarted = false;

  const shutdown = async (reason: string, exitCode: number): Promise<void> => {
    if (shutdownStarted) {
      return;
    }
    shutdownStarted = true;
    clearInterval(keepAlive);

    console.log(`[CLUE] Shutting down (${reason})`);
    try {
      if (platform) {
        await platform.stop();
        console.log(`[CLUE] Platform stopped (${platform.getState()})`);
      }
    } catch (error) {
      console.error('[CLUE] Platform shutdown failed', error);
      exitCode = 1;
    }
    process.exitCode = exitCode;
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT', 0);
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM', 0);
  });

  try {
    platform = createPlatform();
    await platform.init();
    await platform.start();
    const ctx = platform.getContext();
    console.log(
      `[CLUE] Platform running: ${ctx.name} v${ctx.version} (${ctx.modules.length} modules active) - press Ctrl+C to stop`
    );
  } catch (error) {
    console.error('[CLUE] Platform startup failed', error);
    await shutdown('startup failure', 1);
  }
}

// Composition entry point when executed directly
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  void runDevelopmentPlatform();
}
