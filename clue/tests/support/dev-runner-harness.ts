/**
 * Child-process harness for the managed development runner.
 *
 * It runs the real `runManagedPlatform()` with a real `CluePlatformComposition`
 * that can be held at synchronization barriers inside `init()`, `start()`, and
 * `stop()`. The parent test process releases barriers over IPC and delivers real
 * OS signals at exact points of the startup/shutdown sequence, so no test
 * depends on how long an operation takes.
 *
 * Protocol (Node.js IPC):
 * - child -> parent: `HarnessEvent` objects, delivered in order;
 * - parent -> child: `{ type: 'release', gate }` releases one barrier.
 *
 * This file is a support script, not a test: it is started by
 * `tests/dev-runner-signals.test.ts` and is never run by `npm test` directly.
 */

import { inspect } from 'node:util';
import {
  CluePlatformComposition,
  runManagedPlatform,
  type ManagedPlatformPhase,
} from '../../dist/index.js';
import {
  BackendTokens,
  type IClueModule,
  type ModuleRegistry,
} from '../../backend/dist/index.js';
import {
  ClueError,
  asModuleId,
  asSemVer,
  type LifecycleState,
} from '../../shared/dist/index.js';

export type GateName = 'init' | 'start' | 'stop';

export interface HarnessConfig {
  /** Hold inside `platform.init()` while the platform is `initializing`. */
  readonly holdInit?: boolean;
  /** Hold inside `platform.start()` while the platform is `starting`. */
  readonly holdStart?: boolean;
  /** Hold inside `platform.stop()` while the shutdown is in progress. */
  readonly holdStop?: boolean;
  /** Reject `platform.init()` once the init barrier is released. */
  readonly failInit?: boolean;
  /** Reject `platform.start()` once the start barrier is released. */
  readonly failStart?: boolean;
}

export type PlatformEvent =
  | 'init-settled'
  | 'init-rejected'
  | 'start-settled'
  | 'start-rejected'
  | 'stop-entered'
  | 'stop-settled'
  | 'stop-rejected';

export type LogLevel = 'debug' | 'log' | 'warn' | 'error';

export type HarnessEvent =
  | { readonly type: 'gate-entered'; readonly gate: GateName; readonly state: LifecycleState }
  | { readonly type: 'phase'; readonly phase: ManagedPlatformPhase }
  | {
      readonly type: 'platform';
      readonly event: PlatformEvent;
      readonly state: LifecycleState;
      readonly code?: string;
    }
  | {
      readonly type: 'snapshot';
      readonly platform: LifecycleState;
      readonly host: LifecycleState;
      readonly manager: LifecycleState;
      readonly containerDisposed: boolean;
      readonly registry: Readonly<Record<string, string>>;
      readonly modules: Readonly<Record<string, string>>;
    }
  | { readonly type: 'log'; readonly level: LogLevel; readonly message: string }
  | { readonly type: 'unhandled-rejection'; readonly message: string }
  | { readonly type: 'uncaught-exception'; readonly message: string }
  | { readonly type: 'runner-finished'; readonly exitCode: number | undefined };

const config = JSON.parse(process.env['CLUE_DEV_RUNNER_HARNESS'] ?? '{}') as HarnessConfig;

function describe(value: unknown): string {
  return typeof value === 'string' ? value : inspect(value, { depth: 4 });
}

function send(event: HarnessEvent): void {
  process.send?.(event);
}

function forward(level: LogLevel): (...args: unknown[]) => void {
  return (...args: unknown[]): void => {
    send({ type: 'log', level, message: args.map(describe).join(' ') });
  };
}

// Every console channel becomes an ordered IPC event, so the parent sees runner
// and backend output in the exact order it was produced.
console.debug = forward('debug');
console.log = forward('log');
console.warn = forward('warn');
console.error = forward('error');

process.on('unhandledRejection', (reason: unknown) => {
  send({ type: 'unhandled-rejection', message: describe(reason) });
  process.exitCode = 1;
});

process.on('uncaughtException', (error: unknown) => {
  send({ type: 'uncaught-exception', message: describe(error) });
  process.exitCode = 1;
});

// --- Synchronization barriers -------------------------------------------------

const gateWaiters: Record<GateName, Array<() => void>> = { init: [], start: [], stop: [] };
const releasedGates = new Set<GateName>();

function release(gate: GateName): void {
  releasedGates.add(gate);
  const waiters = gateWaiters[gate].splice(0);
  for (const resolve of waiters) {
    resolve();
  }
}

async function hold(gate: GateName, state: LifecycleState): Promise<void> {
  if (releasedGates.has(gate)) {
    return;
  }
  send({ type: 'gate-entered', gate, state });
  await new Promise<void>((resolve) => {
    gateWaiters[gate].push(resolve);
  });
}

process.on('message', (message: unknown) => {
  const command = message as { readonly type?: unknown; readonly gate?: unknown };
  if (
    command.type === 'release' &&
    (command.gate === 'init' || command.gate === 'start' || command.gate === 'stop')
  ) {
    release(command.gate);
  }
});

// --- Gated platform ------------------------------------------------------------

function platformEvent(
  event: PlatformEvent,
  state: LifecycleState,
  error: unknown
): HarnessEvent {
  const code = error instanceof ClueError ? error.code : undefined;
  return code === undefined
    ? { type: 'platform', event, state }
    : { type: 'platform', event, state, code };
}

/**
 * A module that holds module initialization, which happens inside
 * `platform.start()`, so a signal can be delivered while the platform is
 * `starting`.
 */
function createBlockerModule(getState: () => LifecycleState): IClueModule {
  return {
    metadata: {
      id: asModuleId('test.blocker'),
      name: 'test.blocker',
      version: asSemVer('1.0.0'),
      kind: 'backend',
      description: 'Holds module initialization so a signal can arrive during start()',
      capabilities: [],
      dependencies: ['backend.core', 'frontend.ui'],
    },
    init: async () => {
      if (config.holdStart === true || config.failStart === true) {
        await hold('start', getState());
      }
      if (config.failStart === true) {
        throw new Error('injected start failure');
      }
    },
  };
}

class GatedPlatform extends CluePlatformComposition {
  // Resolved while the container is alive. The registry object itself stays
  // readable after the container has been disposed.
  private readonly moduleRegistry: ModuleRegistry = this.getBackendHost().container.resolve(
    BackendTokens.Registry
  );

  protected override async registerModules(): Promise<void> {
    await super.registerModules();

    if (config.holdStart === true || config.failStart === true) {
      await this.getBackendHost().moduleManager.registerModule(
        createBlockerModule(() => this.getState())
      );
    }

    if (config.holdInit === true || config.failInit === true) {
      // `init()` has already entered `initializing`.
      await hold('init', this.getState());
    }
    if (config.failInit === true) {
      throw new Error('injected init failure');
    }
  }

  override async init(): Promise<void> {
    try {
      await super.init();
      send({ type: 'platform', event: 'init-settled', state: this.getState() });
    } catch (error) {
      send(platformEvent('init-rejected', this.getState(), error));
      throw error;
    }
  }

  override async start(): Promise<void> {
    try {
      await super.start();
      send({ type: 'platform', event: 'start-settled', state: this.getState() });
    } catch (error) {
      send(platformEvent('start-rejected', this.getState(), error));
      throw error;
    }
  }

  override async stop(): Promise<void> {
    send({ type: 'platform', event: 'stop-entered', state: this.getState() });
    if (config.holdStop === true) {
      await hold('stop', this.getState());
    }

    try {
      await super.stop();
      send({ type: 'platform', event: 'stop-settled', state: this.getState() });
      send(this.snapshot());
    } catch (error) {
      send(platformEvent('stop-rejected', this.getState(), error));
      throw error;
    }
  }

  private snapshot(): HarnessEvent {
    const host = this.getBackendHost();
    const registrations = this.moduleRegistry.list();

    let containerDisposed = false;
    try {
      host.container.resolve(BackendTokens.Registry);
    } catch {
      containerDisposed = true;
    }

    return {
      type: 'snapshot',
      platform: this.getState(),
      host: host.lifecycle.getState(),
      manager: host.moduleManager.getState(),
      containerDisposed,
      registry: Object.fromEntries(
        registrations.map((registration) => [registration.metadata.id, registration.status])
      ),
      modules: Object.fromEntries(
        registrations.map((registration) => [
          registration.metadata.id,
          host.moduleManager.getModuleState(registration.metadata.id),
        ])
      ),
    };
  }
}

// --- Run the managed platform --------------------------------------------------

const platform = new GatedPlatform();

void (async (): Promise<void> => {
  try {
    await runManagedPlatform({
      createPlatform: () => platform,
      onPhaseChange: (phase) => send({ type: 'phase', phase }),
    });
  } catch (error) {
    send({ type: 'uncaught-exception', message: `runner rejected: ${describe(error)}` });
    process.exitCode = 1;
  } finally {
    const exitCode = process.exitCode;
    send({
      type: 'runner-finished',
      exitCode: typeof exitCode === 'number' ? exitCode : undefined,
    });
    // Let the final message flush, then close the IPC channel so the process
    // can exit with the runner's exit code.
    setImmediate(() => {
      if (process.connected) {
        process.disconnect();
      }
    });
  }
})();
