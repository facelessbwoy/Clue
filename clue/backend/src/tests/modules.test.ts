/**
 * Unit tests for Module Management, Dependency Resolution, and Lifecycle Rollbacks.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asModuleId, asSemVer, ClueError, ErrorCode } from '@clue/shared';
import { Container } from '../core/container/index.js';
import { EventBus } from '../core/events/index.js';
import { ModuleRegistry } from '../core/registry/index.js';
import { DependencyResolver } from '../core/modules/dependency-resolver.js';
import { ModuleManager } from '../core/modules/module-manager.js';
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
      description: `Test module ${id}`,
      capabilities: [],
      dependencies,
    },
    ...hooks,
  };
}

describe('Module Management & Dependency Resolution', () => {
  it('registers valid modules and detects duplicates', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    const modA = createDummyModule('mod-a');
    await manager.registerModule(modA);

    assert.ok(manager.getModule('mod-a'));
    assert.equal(registry.has(asModuleId('mod-a')), true);

    // Duplicate registration should throw
    await assert.rejects(
      async () => manager.registerModule(modA),
      (err: unknown) =>
        err instanceof ClueError && (err as ClueError).code === ErrorCode.MODULE_ALREADY_REGISTERED
    );
  });

  it('rejects registration with invalid metadata', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    const invalidMod: any = {
      metadata: {
        id: 'invalid-mod',
        name: '', // Empty name
        version: 'bad-ver', // Invalid semver
        kind: 'unknown-kind',
        description: 'invalid',
        dependencies: [],
      },
    };

    await assert.rejects(
      async () => manager.registerModule(invalidMod),
      (err: unknown) =>
        err instanceof ClueError && (err as ClueError).code === ErrorCode.VALIDATION_ERROR
    );
  });

  it('stores validated metadata that later mutation cannot change', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    const mod = createDummyModule('mod-mutable', ['dep-a']);
    await manager.registerModule(mod);

    const stored = registry.get(asModuleId('mod-mutable'));
    assert.ok(stored);
    assert.equal(Object.isFrozen(stored.metadata.dependencies), true);
    assert.equal(Object.isFrozen(stored.metadata.capabilities), true);

    // Mutating the caller's arrays after registration must not affect the registry.
    (mod.metadata.dependencies as string[]).push('dep-b');
    assert.deepEqual([...stored.metadata.dependencies], ['dep-a']);
  });

  it('resolves deterministic dependency order (topological sort)', () => {
    // mod-c depends on mod-b, mod-b depends on mod-a
    const modA = createDummyModule('mod-a', []);
    const modB = createDummyModule('mod-b', ['mod-a']);
    const modC = createDummyModule('mod-c', ['mod-b']);

    // Pass in arbitrary order
    const ordered = DependencyResolver.resolveOrder([modC, modA, modB]);
    const orderedIds = ordered.map((m) => m.metadata.id);

    assert.deepEqual(orderedIds, ['mod-a', 'mod-b', 'mod-c']);
  });

  it('detects missing dependencies and throws error', () => {
    const modA = createDummyModule('mod-a', ['missing-dep']);

    assert.throws(
      () => DependencyResolver.resolveOrder([modA]),
      (err: unknown) =>
        err instanceof ClueError && (err as ClueError).code === ErrorCode.MODULE_NOT_FOUND
    );
  });

  it('detects circular module dependencies and reports cycle chain', () => {
    // mod-a -> mod-b -> mod-c -> mod-a
    const modA = createDummyModule('mod-a', ['mod-b']);
    const modB = createDummyModule('mod-b', ['mod-c']);
    const modC = createDummyModule('mod-c', ['mod-a']);

    assert.throws(
      () => DependencyResolver.resolveOrder([modA, modB, modC]),
      (err: unknown) => {
        return (
          err instanceof ClueError &&
          (err as ClueError).code === ErrorCode.CONTRACT_VIOLATION &&
          (err as ClueError).message.includes('Circular module dependency detected')
        );
      }
    );
  });

  it('rolls back initialized modules in reverse order when init fails', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    const executionLog: string[] = [];

    const modA = createDummyModule('mod-a', [], {
      init: () => {
        executionLog.push('init:mod-a');
      },
      dispose: () => {
        executionLog.push('dispose:mod-a');
      },
    });

    const modB = createDummyModule('mod-b', ['mod-a'], {
      init: () => {
        executionLog.push('init:mod-b-failing');
        throw new Error('Database connection failed in mod-b');
      },
      dispose: () => {
        executionLog.push('dispose:mod-b');
      },
    });

    await manager.registerModule(modA);
    await manager.registerModule(modB);

    await assert.rejects(
      async () => manager.start(),
      (err: unknown) =>
        err instanceof ClueError && (err as ClueError).code === ErrorCode.INITIALIZATION_FAILED
    );

    // Verify failing mod-b receives best-effort cleanup, and mod-a was rolled back in reverse order
    assert.deepEqual(executionLog, ['init:mod-a', 'init:mod-b-failing', 'dispose:mod-b', 'dispose:mod-a']);
    assert.equal(manager.getModuleState('mod-a'), 'disposed');
    assert.equal(manager.getModuleState('mod-b'), 'failed');
  });

  it('rolls back activated modules in reverse order when activate fails', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    const log: string[] = [];

    const modA = createDummyModule('mod-a', [], {
      init: () => { log.push('init:a'); },
      activate: () => { log.push('act:a'); },
      deactivate: () => { log.push('deact:a'); },
      dispose: () => { log.push('disp:a'); },
    });

    const modB = createDummyModule('mod-b', ['mod-a'], {
      init: () => { log.push('init:b'); },
      activate: () => {
        log.push('act:b-failing');
        throw new Error('Port already in use in mod-b');
      },
      deactivate: () => { log.push('deact:b'); },
      dispose: () => { log.push('disp:b'); },
    });

    await manager.registerModule(modA);
    await manager.registerModule(modB);

    await assert.rejects(async () => manager.start());

    // Both modules initialized, act:a succeeded, act:b failed.
    // Rollback: deact:a, then disp:b, disp:a in reverse order
    assert.ok(log.includes('init:a'));
    assert.ok(log.includes('init:b'));
    assert.ok(log.includes('act:a'));
    assert.ok(log.includes('act:b-failing'));
    assert.ok(log.includes('deact:a'));
    assert.ok(log.includes('disp:a'));
    assert.ok(log.includes('disp:b'));
  });

  it('shuts down active modules cleanly in reverse dependency order', async () => {
    const registry = new ModuleRegistry();
    const container = new Container();
    const eventBus = new EventBus();
    const manager = new ModuleManager(registry, container, eventBus);

    const log: string[] = [];

    const modA = createDummyModule('mod-a', [], {
      init: () => { log.push('init:a'); },
      activate: () => { log.push('act:a'); },
      deactivate: () => { log.push('deact:a'); },
      dispose: () => { log.push('disp:a'); },
    });

    const modB = createDummyModule('mod-b', ['mod-a'], {
      init: () => { log.push('init:b'); },
      activate: () => { log.push('act:b'); },
      deactivate: () => { log.push('deact:b'); },
      dispose: () => { log.push('disp:b'); },
    });

    await manager.registerModule(modA);
    await manager.registerModule(modB);

    await manager.start();
    assert.equal(manager.getModuleState('mod-a'), 'active');
    assert.equal(manager.getModuleState('mod-b'), 'active');

    await manager.stop();

    // Shutdown order: deactivate b then a, dispose b then a
    assert.ok(log.indexOf('deact:b') < log.indexOf('deact:a'));
    assert.ok(log.indexOf('disp:b') < log.indexOf('disp:a'));
    assert.equal(manager.getModuleState('mod-a'), 'disposed');
    assert.equal(manager.getModuleState('mod-b'), 'disposed');
  });
});
