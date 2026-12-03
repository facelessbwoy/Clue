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
   *
   * Protected so a subclass can hold initialization at a barrier while the
   * platform is in the `initializing` state.
   */
  protected async registerModules(): Promise<void> {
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

/** Phase of the managed development runner. */
export type ManagedPlatformPhase = 'starting' | 'running' | 'stopping' | 'stopped';

export interface ManagedPlatformOptions {
  /** Creates the platform to run. Defaults to `createPlatform()`. */
  readonly createPlatform?: () => CluePlatformComposition;
  /** Called whenever the runner enters a new phase. */
  readonly onPhaseChange?: (phase: ManagedPlatformPhase) => void;
}

/**
 * Runs the platform as a managed development process: registers and validates the
 * modules, starts them through the backend host lifecycle (dependency resolution
 * and rollback included), stays alive without opening any listener, and shuts
 * down cleanly on SIGINT/SIGTERM.
 *
 * Startup and shutdown are serialized. `stop()` is called from exactly one place,
 * after the startup operation (`init()` then `start()`) has settled, because
 * calling it while startup is still running races those operations and can be an
 * invalid lifecycle transition (`initializing -> stopping`, `starting -> stopping`).
 *
 * - Startup succeeds and no signal arrives: the process stays alive until the
 *   first SIGINT/SIGTERM, then shuts down gracefully and exits 0.
 * - A signal arrives during startup: the request is recorded, startup is allowed
 *   to settle, and the shutdown then runs once and exits 0.
 * - Startup fails: whatever was initialized is cleaned up and the process exits 1,
 *   whether or not a signal was received.
 * - Further signals never trigger a second shutdown.
 */
export async function runManagedPlatform(options: ManagedPlatformOptions = {}): Promise<void> {
  const create = options.createPlatform ?? createPlatform;

  // Keeps the event loop alive without binding a port. Cleared before shutdown.
  const keepAlive = setInterval(() => {}, 60_000);

  let phase: ManagedPlatformPhase = 'starting';
  let platform: CluePlatformComposition | undefined;

  // The first signal received during startup becomes the shutdown reason.
  let pendingSignal: NodeJS.Signals | undefined;
  let resolveSignal: ((signal: NodeJS.Signals) => void) | undefined;
  const signalAfterStartup = new Promise<NodeJS.Signals>((resolve) => {
    resolveSignal = resolve;
  });

  const enterPhase = (next: ManagedPlatformPhase): void => {
    phase = next;
    options.onPhaseChange?.(next);
  };
  enterPhase('starting');

  const onSignal = (signal: NodeJS.Signals): void => {
    if (phase === 'starting') {
      // Startup has not settled: record the request and honor it afterwards.
      pendingSignal ??= signal;
      console.log(
        `[CLUE] Received ${signal} during startup - shutdown deferred until startup settles`
      );
      return;
    }

    if (phase === 'running' && resolveSignal !== undefined) {
      // First signal after startup: hand it to the main flow, which owns the
      // shutdown. The resolver is consumed so it cannot be used twice.
      const resolve = resolveSignal;
      resolveSignal = undefined;
      resolve(signal);
      return;
    }

    // A shutdown was already requested or completed: cleanup never runs twice.
    console.log(`[CLUE] Ignoring ${signal}: shutdown already requested`);
  };

  const onSigint = (): void => onSignal('SIGINT');
  const onSigterm = (): void => onSignal('SIGTERM');

  // Registered before startup begins so no signal can be missed.
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);

  const shutdown = async (reason: string, exitCode: number): Promise<void> => {
    clearInterval(keepAlive);
    enterPhase('stopping');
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
    enterPhase('stopped');
  };

  try {
    let startupFailed = false;

    try {
      platform = create();
      await platform.init();
      await platform.start();
      enterPhase('running');
      const ctx = platform.getContext();
      console.log(
        `[CLUE] Platform running: ${ctx.name} v${ctx.version} (${ctx.modules.length} modules active) - press Ctrl+C to stop`
      );
    } catch (error) {
      console.error('[CLUE] Platform startup failed', error);
      startupFailed = true;
    }

    // Startup has settled: this is the only place a shutdown is started.
    if (startupFailed) {
      await shutdown('startup failure', 1);
    } else {
      await shutdown(pendingSignal ?? (await signalAfterStartup), 0);
    }
  } finally {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
  }
}

// Composition entry point when executed directly
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  void runManagedPlatform().catch((error: unknown) => {
    console.error('[CLUE] Development runner failed', error);
    process.exitCode = 1;
  });
}
