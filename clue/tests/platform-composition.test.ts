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

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function waitFor(condition: () => boolean, timeoutMs: number, description: string) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      assert.fail(`Timed out waiting for ${description}`);
    }
    await delay(50);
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
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
} {
  const child = spawn('npm', ['run', 'dev'], {
    cwd: clueRoot,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });

  let output = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    output += chunk;
  });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    output += chunk;
  });

  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveExit) => {
      child.once('exit', (code, signal) => {
        resolveExit({ code, signal });
      });
    }
  );

  return { child, output: () => output, exited };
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
      const { child, output, exited } = startDevProcess({ ...process.env, LOG_LEVEL: 'error' });

      try {
        await waitFor(
          () => output().includes('[CLUE] Platform running'),
          30_000,
          'the dev process to report a running platform'
        );
        await delay(750);
        assert.equal(child.exitCode, null, 'the dev process must keep running after startup');
        assert.equal(child.signalCode, null);

        process.kill(-(child.pid as number), 'SIGTERM');

        const result = await Promise.race([exited, delay(30_000).then(() => 'timeout' as const)]);
        if (result === 'timeout') {
          assert.fail('the dev process must exit after SIGTERM');
        }

        assert.match(output(), /\[CLUE\] Shutting down \(SIGTERM\)/);
        assert.match(output(), /\[CLUE\] Platform stopped \(stopped\)/);
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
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
    const { output, exited } = startDevProcess({ ...process.env, LOG_LEVEL: 'verbose' });

    const result = await Promise.race([exited, delay(30_000).then(() => 'timeout' as const)]);
    if (result === 'timeout') {
      assert.fail('the dev process must exit when startup fails');
    }

    assert.equal(result.code, 1);
    assert.match(output(), /\[CLUE\] Platform startup failed/);
    assert.match(output(), /\[CLUE\] Shutting down \(startup failure\)/);
  });
});

