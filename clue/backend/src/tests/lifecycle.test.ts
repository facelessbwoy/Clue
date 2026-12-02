/**
 * Unit tests for Application Lifecycle, ShutdownManager, and Host Orchestration.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asModuleId, asSemVer, ClueError, ErrorCode } from '@clue/shared';
import { ApplicationLifecycle } from '../app/lifecycle/application-lifecycle.js';
import { ShutdownManager } from '../app/shutdown/shutdown-manager.js';
import { createApplicationHost } from '../app/bootstrap/bootstrap.js';
import type { IClueModule } from '../core/modules/module-contract.js';

describe('Application Lifecycle & Host Orchestration', () => {
  it('manages valid lifecycle transitions', () => {
    const lifecycle = new ApplicationLifecycle();
    assert.equal(lifecycle.getState(), 'CREATED');

    lifecycle.transitionTo('INITIALIZING');
    assert.equal(lifecycle.getState(), 'INITIALIZING');

    lifecycle.transitionTo('READY');
    assert.equal(lifecycle.getState(), 'READY');
    assert.equal(lifecycle.isReady(), true);

    lifecycle.transitionTo('STOPPING');
    assert.equal(lifecycle.getState(), 'STOPPING');

    lifecycle.transitionTo('STOPPED');
    assert.equal(lifecycle.getState(), 'STOPPED');
    assert.equal(lifecycle.isStopped(), true);
  });

  it('rejects invalid lifecycle transitions', () => {
    const lifecycle = new ApplicationLifecycle();

    // Cannot jump from CREATED directly to READY
    assert.throws(
      () => lifecycle.transitionTo('READY'),
      (err: unknown) =>
        err instanceof ClueError && (err as ClueError).code === ErrorCode.LIFECYCLE_TRANSITION_INVALID
    );
  });

  it('executes shutdown hooks in LIFO order and is idempotent', async () => {
    const lifecycle = new ApplicationLifecycle();
    lifecycle.transitionTo('INITIALIZING');
    lifecycle.transitionTo('READY');

    const shutdownManager = new ShutdownManager(lifecycle, 3000);
    const executionOrder: string[] = [];

    shutdownManager.addHook(async () => {
      executionOrder.push('first-hook');
    });

    shutdownManager.addHook(async () => {
      executionOrder.push('second-hook');
    });

    // Run shutdown twice in parallel to test idempotency
    await Promise.all([
      shutdownManager.shutdown('Reason A'),
      shutdownManager.shutdown('Reason B'),
    ]);

    // Second hook registered should execute before first hook (LIFO)
    assert.deepEqual(executionOrder, ['second-hook', 'first-hook']);
    assert.equal(lifecycle.getState(), 'STOPPED');
  });

  it('orchestrates complete application host startup, health check, and shutdown', async () => {
    const host = createApplicationHost({
      configOverrides: {
        appName: 'test-host',
        port: 4500,
        logLevel: 'error', // quiet in tests
      },
    });

    assert.equal(host.lifecycle.getState(), 'CREATED');

    await host.start();
    assert.equal(host.lifecycle.getState(), 'READY');

    const health = await host.checkHealth();
    assert.equal(health.status, 'healthy');
    assert.ok(health.components.backend);

    await host.stop('Test complete');
    assert.equal(host.lifecycle.getState(), 'STOPPED');
  });

  it('transitions to FAILED and cleans up when module startup fails', async () => {
    const host = createApplicationHost({
      configOverrides: {
        appName: 'failing-host',
        logLevel: 'error',
      },
    });

    const failingModule: IClueModule = {
      metadata: {
        id: asModuleId('failing.module'),
        name: 'FailingModule',
        version: asSemVer('1.0.0'),
        kind: 'backend',
        description: 'Module that fails in init',
        capabilities: [],
        dependencies: [],
      },
      init: () => {
        throw new Error('Critical boot error in failing module');
      },
    };

    await host.moduleManager.registerModule(failingModule);

    await assert.rejects(async () => host.start());

    // Lifecycle should be stopped/failed
    assert.equal(host.lifecycle.getState(), 'STOPPED');
  });
});
