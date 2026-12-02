/**
 * Regression test suite verifying Phase 3 lifecycle, rollback, and disposal corrections.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asModuleId, asSemVer, ClueError, ErrorCode } from '@clue/shared';
import { Container, createToken } from '../core/container/index.js';
import { EventBus } from '../core/events/index.js';
import { ModuleRegistry } from '../core/registry/index.js';
import { ModuleManager } from '../core/modules/module-manager.js';
import { createApplicationHost } from '../app/bootstrap/bootstrap.js';
import type { IClueModule } from '../core/modules/module-contract.js';

function createDummyModule(
  id: string,
  dependencies: string[] = [],
  hooks: {
    init?: () => Promise<void> | void;
    activate?: () => Promise<void> | void;
    deactivate?: () => Promise<void> | void;
    dispose?: () => Promise<void> | void;
  } = {}
): IClueModule {
  return {
    metadata: {
      id: asModuleId(id),
      name: `module-${id}`,
      version: asSemVer('1.0.0'),
      kind: 'backend',
      description: `Regression test module ${id}`,
      capabilities: [],
      dependencies,
    },
    ...hooks,
  };
}

describe('Phase 3 Lifecycle & Resource Management Corrections', () => {
  it('1. Module shutdown executes before container disposal', async () => {
    const executionOrder: string[] = [];

    const host = createApplicationHost({
      configOverrides: { appName: 'shutdown-order-test', logLevel: 'error' },
    });

    const TestToken = createToken<{ message: string }>('TestDependency');
    host.container.registerSingleton(TestToken, () => ({ message: 'available' }));

    const testModule = createDummyModule('mod-order', [], {
      deactivate: () => {
        // Module should be able to resolve container services during shutdown
        const dep = host.container.resolve(TestToken);
        executionOrder.push(`module-deactivate:${dep.message}`);
      },
      dispose: () => {
        executionOrder.push('module-dispose');
      },
    });

    // Register a disposable container service that logs its disposal
    const DisposableToken = createToken<any>('DisposableService');
    host.container.registerSingleton(DisposableToken, () => ({
      dispose: () => {
        executionOrder.push('container-disposal');
      },
    }));
    host.container.resolve(DisposableToken);

    await host.moduleManager.registerModule(testModule);
    await host.start();

    await host.stop('Testing shutdown order');

    // Expected order: Module shutdown (deactivate/dispose) -> Container disposal
    assert.deepEqual(executionOrder, [
      'module-deactivate:available',
      'module-dispose',
      'container-disposal',
    ]);
  });

  it('2. A module whose init() throws receives best-effort cleanup', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    let failingModuleDisposed = false;

    const failingMod = createDummyModule('failing-init', [], {
      init: () => {
        throw new Error('Failure during initialization phase');
      },
      dispose: () => {
        failingModuleDisposed = true;
      },
    });

    await manager.registerModule(failingMod);

    await assert.rejects(async () => manager.start());

    // Failing module must receive best-effort cleanup
    assert.equal(failingModuleDisposed, true);
    assert.equal(manager.getModuleState('failing-init'), 'failed');
  });

  it('3. Previously initialized modules are cleaned up in reverse dependency order', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    const cleanupOrder: string[] = [];

    const mod1 = createDummyModule('mod-1', [], {
      dispose: () => {
        cleanupOrder.push('mod-1');
      },
    });

    const mod2 = createDummyModule('mod-2', ['mod-1'], {
      dispose: () => {
        cleanupOrder.push('mod-2');
      },
    });

    const mod3 = createDummyModule('mod-3', ['mod-2'], {
      init: () => {
        throw new Error('Mod 3 fails init');
      },
      dispose: () => {
        cleanupOrder.push('mod-3');
      },
    });

    await manager.registerModule(mod1);
    await manager.registerModule(mod2);
    await manager.registerModule(mod3);

    await assert.rejects(async () => manager.start());

    // Expected rollback order: mod-3 (failing), mod-2, mod-1
    assert.deepEqual(cleanupOrder, ['mod-3', 'mod-2', 'mod-1']);
  });

  it('4. A partially activated module receives appropriate cleanup', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    let deactivated = false;
    let disposed = false;

    const modA = createDummyModule('partial-act', [], {
      activate: () => {
        throw new Error('Activation exploded');
      },
      deactivate: () => {
        deactivated = true;
      },
      dispose: () => {
        disposed = true;
      },
    });

    await manager.registerModule(modA);

    await assert.rejects(async () => manager.start());

    assert.equal(deactivated, true);
    assert.equal(disposed, true);
    assert.equal(manager.getModuleState('partial-act'), 'failed');
  });

  it('5. Successfully activated modules are deactivated in reverse activation order', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    const deactivationOrder: string[] = [];

    const mod1 = createDummyModule('mod-1', [], {
      deactivate: () => {
        deactivationOrder.push('mod-1');
      },
    });

    const mod2 = createDummyModule('mod-2', ['mod-1'], {
      deactivate: () => {
        deactivationOrder.push('mod-2');
      },
    });

    const mod3 = createDummyModule('mod-3', ['mod-2'], {
      activate: () => {
        throw new Error('Mod 3 activation fails');
      },
    });

    await manager.registerModule(mod1);
    await manager.registerModule(mod2);
    await manager.registerModule(mod3);

    await assert.rejects(async () => manager.start());

    // mod-2 activated after mod-1, so deactivation order must be mod-2 then mod-1
    assert.deepEqual(deactivationOrder, ['mod-2', 'mod-1']);
  });

  it('6. Modules that never initialized are never disposed', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    let mod2Disposed = false;

    const mod1 = createDummyModule('mod-1', [], {
      init: () => {
        throw new Error('Mod 1 crashes immediately in init');
      },
    });

    const mod2 = createDummyModule('mod-2', ['mod-1'], {
      dispose: () => {
        mod2Disposed = true;
      },
    });

    await manager.registerModule(mod1);
    await manager.registerModule(mod2);

    await assert.rejects(async () => manager.start());

    // mod-2 never initialized, so dispose must NEVER be called on it
    assert.equal(mod2Disposed, false);
    assert.equal(manager.getModuleState('mod-2'), 'uninitialized');
  });

  it('7. Activation failure does not leave registry entries marked active', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    const mod1 = createDummyModule('mod-1', []);
    const mod2 = createDummyModule('mod-2', ['mod-1'], {
      activate: () => {
        throw new Error('Activation failed on mod-2');
      },
    });

    await manager.registerModule(mod1);
    await manager.registerModule(mod2);

    await assert.rejects(async () => manager.start());

    // Neither module should be marked active in the registry
    const reg1 = registry.get(asModuleId('mod-1'));
    const reg2 = registry.get(asModuleId('mod-2'));

    assert.notEqual(reg1?.status, 'active');
    assert.notEqual(reg2?.status, 'active');
    assert.equal(reg1?.status, 'disabled');
    assert.equal(reg2?.status, 'disabled');
  });

  it('8. Cleanup failures do not mask the original initialization error', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    const mod = createDummyModule('double-fault', [], {
      init: () => {
        throw new Error('Original init failure message');
      },
      dispose: () => {
        throw new Error('Secondary disposal failure');
      },
    });

    await manager.registerModule(mod);

    await assert.rejects(
      async () => manager.start(),
      (err: unknown) => {
        return (
          err instanceof ClueError &&
          err.code === ErrorCode.INITIALIZATION_FAILED &&
          err.message.includes('Original init failure message')
        );
      }
    );
  });

  it('9. Remaining cleanup operations continue after one cleanup operation fails', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    let mod1Disposed = false;

    const mod1 = createDummyModule('mod-1', [], {
      dispose: () => {
        mod1Disposed = true;
      },
    });

    const mod2 = createDummyModule('mod-2', ['mod-1'], {
      dispose: () => {
        throw new Error('Disposal of mod-2 throws');
      },
    });

    const mod3 = createDummyModule('mod-3', ['mod-2'], {
      init: () => {
        throw new Error('Mod 3 fails init');
      },
    });

    await manager.registerModule(mod1);
    await manager.registerModule(mod2);
    await manager.registerModule(mod3);

    await assert.rejects(async () => manager.start());

    // Even though mod-2 disposal threw an error, mod-1 disposal must still execute
    assert.equal(mod1Disposed, true);
  });

  it('10. Container disposal failures are reported through structured logging reporter', async () => {
    const reportedFailures: any[] = [];
    const container = new Container((failure) => {
      reportedFailures.push(failure);
    });

    const FailingToken = createToken<any>('FailingService');
    container.registerSingleton(FailingToken, () => ({
      dispose: () => {
        throw new Error('Service disposal broke');
      },
    }));

    container.resolve(FailingToken);
    await container.dispose();

    assert.equal(reportedFailures.length, 1);
    assert.equal(reportedFailures[0].token, 'FailingService');
    assert.equal(reportedFailures[0].error.message, 'Service disposal broke');
    assert.equal(container.getDisposalErrors().length, 1);
  });

  it('11. Container disposal continues after an individual disposer fails', async () => {
    const container = new Container();
    let service2Disposed = false;

    const Token1 = createToken<any>('BrokenService');
    const Token2 = createToken<any>('HealthyService');

    container.registerSingleton(Token1, () => ({
      dispose: () => {
        throw new Error('Broken service throws in dispose');
      },
    }));

    container.registerSingleton(Token2, () => ({
      dispose: () => {
        service2Disposed = true;
      },
    }));

    // Instantiate both
    container.resolve(Token1);
    container.resolve(Token2);

    await container.dispose();

    assert.equal(service2Disposed, true);
    assert.equal(container.getDisposalErrors().length, 1);
  });

  it('12. Repeated shutdown and disposal calls do not execute cleanup twice', async () => {
    let moduleDisposeCount = 0;
    let containerDisposeCount = 0;

    const host = createApplicationHost({
      configOverrides: { appName: 'idempotent-test', logLevel: 'error' },
    });

    const testMod = createDummyModule('idempotent-mod', [], {
      dispose: () => {
        moduleDisposeCount++;
      },
    });

    const TokenD = createToken<any>('IdempotentService');
    host.container.registerSingleton(TokenD, () => ({
      dispose: () => {
        containerDisposeCount++;
      },
    }));
    host.container.resolve(TokenD);

    await host.moduleManager.registerModule(testMod);
    await host.start();

    // Call stop multiple times
    await host.stop('First stop');
    await host.stop('Second stop');
    await host.stop('Third stop');

    assert.equal(moduleDisposeCount, 1);
    assert.equal(containerDisposeCount, 1);
  });

  it('13. Missing dependency in ModuleManager.start() transitions manager to failed and preserves ClueError', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    let initCalled = false;
    let activateCalled = false;

    const mod = createDummyModule('mod-missing-dep', ['non-existent-dep'], {
      init: () => {
        initCalled = true;
      },
      activate: () => {
        activateCalled = true;
      },
    });

    await manager.registerModule(mod);

    await assert.rejects(
      async () => manager.start(),
      (err: unknown) =>
        err instanceof ClueError &&
        err.code === ErrorCode.MODULE_NOT_FOUND &&
        err.message.includes('non-existent-dep')
    );

    assert.equal(manager.getState(), 'failed');
    assert.equal(initCalled, false);
    assert.equal(activateCalled, false);

    // Calling stop() after failed dependency resolution must remain safe
    await manager.stop();
    assert.equal(manager.getState(), 'stopped');
  });

  it('14. Circular dependency in ModuleManager.start() transitions manager to failed and preserves ClueError', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    let lifecycleRan = false;

    const modA = createDummyModule('cycle-a', ['cycle-b'], {
      init: () => {
        lifecycleRan = true;
      },
    });
    const modB = createDummyModule('cycle-b', ['cycle-a'], {
      init: () => {
        lifecycleRan = true;
      },
    });

    await manager.registerModule(modA);
    await manager.registerModule(modB);

    await assert.rejects(
      async () => manager.start(),
      (err: unknown) =>
        err instanceof ClueError &&
        err.code === ErrorCode.CONTRACT_VIOLATION &&
        err.message.includes('Circular module dependency detected')
    );

    assert.equal(manager.getState(), 'failed');
    assert.equal(lifecycleRan, false);

    // Calling stop() after circular dependency failure must remain safe
    await manager.stop();
    assert.equal(manager.getState(), 'stopped');
  });

  it('15. Init rollback preserves original error, captures secondary cleanup failures, marks failed state, and cleans remaining modules', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    let mod1Disposed = false;

    const mod1 = createDummyModule('mod-1', [], {
      dispose: () => {
        mod1Disposed = true;
      },
    });

    const mod2 = createDummyModule('mod-2', ['mod-1'], {
      dispose: () => {
        throw new Error('Secondary dispose failure in mod-2');
      },
    });

    const mod3 = createDummyModule('mod-3', ['mod-2'], {
      init: () => {
        throw new Error('Primary init failure in mod-3');
      },
      dispose: () => {
        throw new Error('Best-effort dispose failure in mod-3');
      },
    });

    await manager.registerModule(mod1);
    await manager.registerModule(mod2);
    await manager.registerModule(mod3);

    let caughtError: unknown;
    try {
      await manager.start();
    } catch (err) {
      caughtError = err;
    }

    assert.ok(caughtError instanceof ClueError);
    assert.equal(caughtError.code, ErrorCode.INITIALIZATION_FAILED);
    assert.ok(caughtError.message.includes('Primary init failure in mod-3'));
    assert.ok(caughtError.cause instanceof Error);
    assert.equal(caughtError.cause.message, 'Primary init failure in mod-3');

    // Inspect structured cleanup failures attached to details
    const detailsFailures = caughtError.details?.cleanupFailures as ReadonlyArray<{
      moduleId: string;
      operation: string;
      message: string;
    }>;
    assert.ok(Array.isArray(detailsFailures));
    assert.equal(detailsFailures.length, 2);
    assert.equal(detailsFailures[0]?.moduleId, 'mod-3');
    assert.equal(detailsFailures[0]?.operation, 'dispose');
    assert.equal(detailsFailures[0]?.message, 'Best-effort dispose failure in mod-3');
    assert.equal(detailsFailures[1]?.moduleId, 'mod-2');
    assert.equal(detailsFailures[1]?.operation, 'dispose');
    assert.equal(detailsFailures[1]?.message, 'Secondary dispose failure in mod-2');

    // Inspect manager's collected cleanup failures
    assert.equal(manager.getCleanupFailures().length, 2);

    // Module with failed cleanup enters 'failed', while remaining module receives cleanup
    assert.equal(manager.getModuleState('mod-3'), 'failed');
    assert.equal(manager.getModuleState('mod-2'), 'failed');
    assert.equal(mod1Disposed, true);
    assert.equal(manager.getModuleState('mod-1'), 'disposed');
    assert.equal(manager.getState(), 'failed');
  });

  it('16. Activation rollback captures secondary deactivation/disposal failures without masking activation error', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    let mod1Disposed = false;
    let mod2Disposed = false;

    const mod1 = createDummyModule('mod-1', [], {
      dispose: () => {
        mod1Disposed = true;
      },
    });

    const mod2 = createDummyModule('mod-2', ['mod-1'], {
      deactivate: () => {
        throw new Error('Deactivate failed on mod-2');
      },
      dispose: () => {
        mod2Disposed = true;
      },
    });

    const mod3 = createDummyModule('mod-3', ['mod-2'], {
      activate: () => {
        throw new Error('Primary activation failure in mod-3');
      },
    });

    await manager.registerModule(mod1);
    await manager.registerModule(mod2);
    await manager.registerModule(mod3);

    let caughtError: unknown;
    try {
      await manager.start();
    } catch (err) {
      caughtError = err;
    }

    assert.ok(caughtError instanceof ClueError);
    assert.equal(caughtError.code, ErrorCode.INITIALIZATION_FAILED);
    assert.ok(caughtError.message.includes('Primary activation failure in mod-3'));

    const detailsFailures = caughtError.details?.cleanupFailures as ReadonlyArray<{
      moduleId: string;
      operation: string;
      message: string;
    }>;
    assert.equal(detailsFailures.length, 1);
    assert.equal(detailsFailures[0]?.moduleId, 'mod-2');
    assert.equal(detailsFailures[0]?.operation, 'deactivate');
    assert.equal(detailsFailures[0]?.message, 'Deactivate failed on mod-2');

    // mod-2 still gets disposed, remains in 'failed' state due to failed deactivation, and mod-1 is disposed
    assert.equal(mod2Disposed, true);
    assert.equal(manager.getModuleState('mod-2'), 'failed');
    assert.equal(mod1Disposed, true);
    assert.equal(manager.getModuleState('mod-1'), 'disposed');
  });

  it('17. Shutdown continues remaining cleanup and preserves structured failures when deactivate/dispose throws', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    let mod1Deactivated = false;
    let mod1Disposed = false;
    let mod2Disposed = false;

    const mod1 = createDummyModule('mod-1', [], {
      deactivate: () => {
        mod1Deactivated = true;
      },
      dispose: () => {
        mod1Disposed = true;
      },
    });

    const mod2 = createDummyModule('mod-2', ['mod-1'], {
      deactivate: () => {
        throw new Error('Shutdown deactivate failure on mod-2');
      },
      dispose: () => {
        mod2Disposed = true;
        throw new Error('Shutdown dispose failure on mod-2');
      },
    });

    await manager.registerModule(mod1);
    await manager.registerModule(mod2);
    await manager.start();

    let stopError: unknown;
    try {
      await manager.stop();
    } catch (err) {
      stopError = err;
    }

    assert.ok(stopError instanceof ClueError);
    assert.equal(stopError.code, ErrorCode.SHUTDOWN_FAILED);

    const failures = stopError.details?.cleanupFailures as ReadonlyArray<{
      moduleId: string;
      operation: string;
      message: string;
    }>;
    assert.equal(failures.length, 2);
    assert.equal(failures[0]?.operation, 'deactivate');
    assert.equal(failures[1]?.operation, 'dispose');

    assert.equal(mod1Deactivated, true);
    assert.equal(mod1Disposed, true);
    assert.equal(mod2Disposed, true);
    assert.equal(manager.getModuleState('mod-1'), 'disposed');
    assert.equal(manager.getModuleState('mod-2'), 'failed');
    assert.equal(manager.getState(), 'failed');
    assert.equal(manager.getCleanupFailures().length, 2);
  });
});
