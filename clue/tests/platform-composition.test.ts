/**
 * Regression tests for the composition root:
 * - modules enter the runtime through the backend registry (metadata validation);
 * - startup and shutdown run through the backend host lifecycle (dependency
 *   resolution, rollback, graceful shutdown);
 * - `npm run dev` runs a managed lifecycle instead of exiting immediately.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPlatform } from '../dist/index.js';
import {
  BackendTokens,
  type IClueModule,
  type ModuleRegistry,
} from '../backend/dist/index.js';
import {
  ClueError,
  ErrorCode,
  asModuleId,
  asSemVer,
} from '../shared/dist/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const clueRoot = resolve(__dirname, '..');

// Keep the structured backend logger quiet while these tests exercise the host.
process.env.LOG_LEVEL = 'error';

const MODULE_IDS = ['backend.core', 'frontend.ui'] as const;

const PROCESS_TIMEOUT_MS = 30_000;

interface ProcessExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

/** Resolves with the event, or fails the test if it does not arrive in time. */
async function withTimeout<T>(event: Promise<T>, description: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'timeout'>((resolveTimeout) => {
    timer = setTimeout(() => {
      resolveTimeout('timeout');
    }, PROCESS_TIMEOUT_MS);
  });

  try {
    const result = await Promise.race([event, timeout]);
    if (result === 'timeout') {
      assert.fail(`Timed out waiting for ${description}`);
    }
    return result;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function registryStatuses(registry: ModuleRegistry): Map<string, string> {
  return new Map(
    registry.list().map((registration) => [registration.metadata.id, registration.status])
  );
}

function isClueError(code: string): (err: unknown) => boolean {
  return (err: unknown) => err instanceof ClueError && err.code === code;
}

function startDevProcess(env: NodeJS.ProcessEnv): {
  child: ChildProcess;
  output: () => string;
  exited: Promise<ProcessExit>;
  /** Resolves once the process has exited and every output stream has closed. */
  closed: Promise<void>;
  /** Resolves as soon as the process output matches, without polling. */
  waitForOutput: (pattern: RegExp, description: string) => Promise<void>;
} {
  const child = spawn('npm', ['run', 'dev'], {
    cwd: clueRoot,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });

  let output = '';
  const onOutput = new Set<() => void>();
  const collect = (chunk: string): void => {
    output += chunk;
    for (const listener of [...onOutput]) {
      listener();
    }
  };
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', collect);
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', collect);

  const exited = new Promise<ProcessExit>((resolveExit) => {
    child.once('exit', (code, signal) => {
      resolveExit({ code, signal });
    });
  });

  const closed = new Promise<void>((resolveClose) => {
    child.once('close', () => {
      resolveClose();
    });
  });

  const waitForOutput = (pattern: RegExp, description: string): Promise<void> =>
    new Promise<void>((resolveWait, rejectWait) => {
      const finish = (error?: Error): void => {
        clearTimeout(timer);
        onOutput.delete(check);
        child.off('close', onExit);
        if (error) {
          rejectWait(error);
        } else {
          resolveWait();
        }
      };
      const check = (): void => {
        if (pattern.test(output)) {
          finish();
        }
      };
      const onExit = (): void => {
        if (!pattern.test(output)) {
          finish(new Error(`The dev process exited before ${description}. Output:\n${output}`));
        }
      };
      const timer = setTimeout(() => {
        finish(new Error(`Timed out waiting for ${description}. Output:\n${output}`));
      }, PROCESS_TIMEOUT_MS);

      if (pattern.test(output)) {
        finish();
        return;
      }
      onOutput.add(check);
      // 'close' fires only after every output stream has been read, so the
      // pattern check cannot miss the final chunk.
      child.once('close', onExit);
    });

  return { child, output: () => output, exited, closed, waitForOutput };
}

describe('Platform composition root', () => {
  it('registers composition modules through the backend registry', async () => {
    const platform = createPlatform();
    assert.equal(platform.getState(), 'uninitialized');
    assert.deepEqual(platform.getContext().modules, [], 'nothing is registered before init()');

    await platform.init();
    assert.equal(platform.getState(), 'initialized');

    const host = platform.getBackendHost();
    const statuses = registryStatuses(host.container.resolve(BackendTokens.Registry));
    assert.deepEqual([...statuses.keys()].sort(), [...MODULE_IDS]);
    assert.deepEqual([...statuses.values()], ['registered', 'registered']);

    assert.deepEqual(
      platform.getContext().modules.map((metadata) => metadata.id).sort(),
      [...MODULE_IDS]
    );
    assert.equal(host.moduleManager.getState(), 'uninitialized');
    for (const id of MODULE_IDS) {
      assert.equal(host.moduleManager.getModuleState(id), 'uninitialized');
    }
  });

  it('rejects a module whose metadata violates the shared schema', async () => {
    const platform = createPlatform();
    await platform.init();

    const host = platform.getBackendHost();
    const invalidModule = {
      metadata: {
        id: 'invalid.module',
        name: '',
        version: 'not-semver',
        kind: 'backend',
        description: 'Invalid metadata',
        capabilities: [],
        dependencies: [],
      },
    } as unknown as IClueModule;

    await assert.rejects(
      async () => host.moduleManager.registerModule(invalidModule),
      isClueError(ErrorCode.VALIDATION_ERROR)
    );
    assert.equal(host.moduleManager.getModule('invalid.module'), undefined);
    const statuses = registryStatuses(host.container.resolve(BackendTokens.Registry));
    assert.equal(statuses.has('invalid.module'), false);
  });

  it('starts and stops modules through the backend host lifecycle', async () => {
    const platform = createPlatform();

    // start() performs init() when the platform has not been initialized yet.
    await platform.start();
    assert.equal(platform.getState(), 'running');

    const host = platform.getBackendHost();
    const registry = host.container.resolve(BackendTokens.Registry);
    assert.equal(host.lifecycle.getState(), 'running');
    assert.equal(host.moduleManager.getState(), 'running');
    assert.deepEqual(
      host.moduleManager.getOrderedModules().map((module) => module.metadata.id),
      [...MODULE_IDS]
    );
    assert.deepEqual([...registryStatuses(registry).values()], ['active', 'active']);
    for (const id of MODULE_IDS) {
      assert.equal(host.moduleManager.getModuleState(id), 'active');
    }

    const health = await platform.check();
    assert.equal(health.status, 'healthy');
    assert.ok(health.components['backend']);
    assert.ok(health.components['frontend']);
    assert.ok(health.components['backend.core']);
    assert.ok(health.components['frontend.ui']);

    await platform.stop();
    assert.equal(platform.getState(), 'stopped');
    assert.equal(host.lifecycle.getState(), 'stopped');
    assert.equal(host.moduleManager.getState(), 'stopped');
    assert.deepEqual([...registryStatuses(registry).values()], ['disabled', 'disabled']);
    for (const id of MODULE_IDS) {
      assert.equal(host.moduleManager.getModuleState(id), 'disposed');
    }

    // The composition stays readable after shutdown.
    assert.deepEqual(
      platform.getContext().modules.map((metadata) => metadata.id).sort(),
      [...MODULE_IDS]
    );

    // stop() is idempotent.
    await platform.stop();
    assert.equal(platform.getState(), 'stopped');
  });

  it('rolls back and shuts down cleanly when a module fails to activate', async () => {
    const platform = createPlatform();
    await platform.init();

    const host = platform.getBackendHost();
    let disposed = false;
    const failingModule: IClueModule = {
      metadata: {
        id: asModuleId('test.failing'),
        name: 'FailingModule',
        version: asSemVer('1.0.0'),
        kind: 'backend',
        description: 'Fails during activation',
        capabilities: [],
        // Declares a real dependency so dependency resolution orders it last.
        dependencies: ['backend.core'],
      },
      activate: () => {
        throw new Error('activation failed');
      },
      dispose: () => {
        disposed = true;
      },
    };
    await host.moduleManager.registerModule(failingModule);
    const registry = host.container.resolve(BackendTokens.Registry);

    await assert.rejects(
      async () => platform.start(),
      isClueError(ErrorCode.INITIALIZATION_FAILED)
    );

    assert.equal(platform.getState(), 'failed');
    assert.equal(host.lifecycle.getState(), 'stopped');
    assert.equal(host.moduleManager.getState(), 'stopped');
    assert.equal(disposed, true);

    // No module stays active, and the registry reflects the rollback.
    assert.equal(host.moduleManager.getModuleState('backend.core'), 'disposed');
    assert.equal(host.moduleManager.getModuleState('frontend.ui'), 'disposed');
    assert.equal(host.moduleManager.getModuleState('test.failing'), 'failed');
    assert.deepEqual([...registryStatuses(registry).values()], ['disabled', 'disabled', 'disabled']);

    const health = await platform.check();
    assert.equal(health.status, 'degraded');

    await platform.stop();
    assert.equal(platform.getState(), 'stopped');
  });

  it('rejects lifecycle calls the shared contract forbids', async () => {
    const platform = createPlatform();
    await platform.init();

    await assert.rejects(
      async () => platform.init(),
      isClueError(ErrorCode.LIFECYCLE_TRANSITION_INVALID)
    );
    assert.equal(platform.getState(), 'initialized');

    await platform.stop();
    await assert.rejects(
      async () => platform.start(),
      isClueError(ErrorCode.LIFECYCLE_TRANSITION_INVALID)
    );
    assert.equal(platform.getState(), 'stopped');
  });

  it(
    'dev entry point keeps running and shuts down gracefully on SIGTERM',
    { skip: process.platform === 'win32' ? 'process-group signals are POSIX-only' : false },
    async () => {
      const { child, output, closed, waitForOutput } = startDevProcess({
        ...process.env,
        LOG_LEVEL: 'error',
      });
      let finished = false;

      try {
        // The runner prints this only after it has entered the running phase, so
        // it is the barrier for "startup has completed".
        await waitForOutput(
          /\[CLUE\] Platform running/,
          'the dev process to report a running platform'
        );

        process.kill(-(child.pid as number), 'SIGTERM');

        // 'close' fires once npm has exited and every output stream is closed,
        // which for a group signal means the runner process has finished too.
        await withTimeout(closed, 'the dev process to finish after SIGTERM');
        finished = true;

        // Handling the signal at all proves the process was still running, and
        // the shutdown sequence proves it stopped the platform gracefully. The
        // signal goes to the whole process group, so npm itself is terminated by
        // it; the runner's own exit codes are asserted in
        // tests/dev-runner-signals.test.ts.
        assert.match(output(), /\[CLUE\] Shutting down \(SIGTERM\)/);
        assert.match(output(), /\[CLUE\] Platform stopped \(stopped\)/);
        assert.doesNotMatch(output(), /\[CLUE\] Platform shutdown failed/);
      } finally {
        if (!finished) {
          try {
            process.kill(-(child.pid as number), 'SIGKILL');
          } catch {
            // The process group is already gone.
          }
        }
      }
    }
  );

  it('dev entry point exits with code 1 when startup fails', async () => {
    // `verbose` is not a valid log level, so backend configuration validation fails.
    const { output, exited, waitForOutput } = startDevProcess({
      ...process.env,
      LOG_LEVEL: 'verbose',
    });

    await waitForOutput(
      /\[CLUE\] Shutting down \(startup failure\)/,
      'the dev process to report a failed startup'
    );
    const result = await withTimeout(exited, 'the dev process to exit when startup fails');

    assert.equal(result.code, 1);
    assert.match(output(), /\[CLUE\] Platform startup failed/);
  });
});

