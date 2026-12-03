/**
 * Regression tests for the authoritative shared lifecycle contract.
 *
 * The platform has exactly one lifecycle vocabulary: `LifecycleState` and
 * `LIFECYCLE_TRANSITIONS` from @clue/shared. These tests pin the transition table,
 * verify the application lifecycle, the module manager, and the application host
 * accept nothing else, and check the compile-time shape of the vocabulary.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ClueError,
  ErrorCode,
  LIFECYCLE_STATES,
  LIFECYCLE_TRANSITIONS,
  isValidLifecycleTransition,
  asModuleId,
  asSemVer,
  type LifecycleState,
} from '@clue/shared';
import { ApplicationLifecycle } from '../app/lifecycle/application-lifecycle.js';
import { createApplicationHost } from '../app/bootstrap/bootstrap.js';
import { Container } from '../core/container/index.js';
import { EventBus } from '../core/events/index.js';
import { ModuleRegistry } from '../core/registry/index.js';
import { ModuleManager } from '../core/modules/module-manager.js';
import type {
  IClueModule,
  ModuleLifecycleState,
} from '../core/modules/module-contract.js';

// ---------------------------------------------------------------------------
// Compile-time assertions (verified by `npm run type-check`)
// ---------------------------------------------------------------------------

type Assert<T extends true> = T;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2)
  ? true
  : false;

/** The shared vocabulary is exactly these eight states. */
export type SharedVocabularyAssertion = Assert<
  Equal<
    LifecycleState,
    | 'uninitialized'
    | 'initializing'
    | 'initialized'
    | 'starting'
    | 'running'
    | 'stopping'
    | 'stopped'
    | 'failed'
  >
>;

/** Module states add exactly these backend-only phases on top of the shared states. */
export type BackendOnlyModuleStatesAssertion = Assert<
  Equal<
    Exclude<ModuleLifecycleState, LifecycleState>,
    'activating' | 'active' | 'deactivating' | 'deactivated' | 'disposed'
  >
>;

/** Module states reuse exactly these shared states. */
export type SharedStatesUsedByModulesAssertion = Assert<
  Equal<
    Extract<ModuleLifecycleState, LifecycleState>,
    'uninitialized' | 'initializing' | 'initialized' | 'failed'
  >
>;

// @ts-expect-error 'READY' is not part of the shared lifecycle vocabulary
const _uppercaseState: LifecycleState = 'READY';
void _uppercaseState;

// ---------------------------------------------------------------------------
// Runtime tests
// ---------------------------------------------------------------------------

const EXPECTED_TRANSITIONS: Record<LifecycleState, ReadonlyArray<LifecycleState>> = {
  uninitialized: ['initializing', 'stopping', 'failed'],
  initializing: ['initialized', 'failed'],
  initialized: ['starting', 'stopping', 'failed'],
  starting: ['running', 'failed'],
  running: ['stopping', 'failed'],
  stopping: ['stopped', 'failed'],
  stopped: [],
  failed: ['stopping', 'stopped'],
};

/** Shortest legal path from a fresh lifecycle to each state. */
const PATH_TO_STATE: Record<LifecycleState, ReadonlyArray<LifecycleState>> = {
  uninitialized: [],
  initializing: ['initializing'],
  initialized: ['initializing', 'initialized'],
  starting: ['initializing', 'initialized', 'starting'],
  running: ['initializing', 'initialized', 'starting', 'running'],
  stopping: ['initializing', 'initialized', 'starting', 'running', 'stopping'],
  stopped: ['initializing', 'initialized', 'starting', 'running', 'stopping', 'stopped'],
  failed: ['initializing', 'failed'],
};

const BACKEND_ONLY_MODULE_STATES: ReadonlyArray<string> = [
  'activating',
  'active',
  'deactivating',
  'deactivated',
  'disposed',
];

function isLifecycleTransitionInvalid(err: unknown): boolean {
  return err instanceof ClueError && err.code === ErrorCode.LIFECYCLE_TRANSITION_INVALID;
}

function createModuleManager(): ModuleManager {
  return new ModuleManager(new ModuleRegistry(), new Container(), new EventBus());
}

describe('Shared lifecycle contract', () => {
  it('pins the lifecycle vocabulary and transition table', () => {
    assert.deepEqual([...LIFECYCLE_STATES].sort(), Object.keys(EXPECTED_TRANSITIONS).sort());
    assert.deepEqual(LIFECYCLE_TRANSITIONS, EXPECTED_TRANSITIONS);
  });

  it('exposes a predicate consistent with the transition table', () => {
    for (const from of LIFECYCLE_STATES) {
      for (const to of LIFECYCLE_STATES) {
        assert.equal(
          isValidLifecycleTransition(from, to),
          EXPECTED_TRANSITIONS[from].includes(to),
          `${from} -> ${to}`
        );
      }
    }
  });

  it('application lifecycle accepts exactly the allowed transitions and nothing else', () => {
    for (const from of LIFECYCLE_STATES) {
      for (const to of LIFECYCLE_STATES) {
        const lifecycle = new ApplicationLifecycle();
        for (const step of PATH_TO_STATE[from]) {
          lifecycle.transitionTo(step);
        }
        assert.equal(lifecycle.getState(), from);

        if (EXPECTED_TRANSITIONS[from].includes(to)) {
          lifecycle.transitionTo(to);
          assert.equal(lifecycle.getState(), to, `${from} -> ${to} must be accepted`);
        } else {
          assert.throws(
            () => lifecycle.transitionTo(to),
            isLifecycleTransitionInvalid,
            `${from} -> ${to} must be rejected`
          );
          assert.equal(lifecycle.getState(), from, `${from} -> ${to} must not change state`);
        }
      }
    }
  });

  it('application lifecycle rejects a state outside the shared vocabulary', () => {
    const lifecycle = new ApplicationLifecycle();
    assert.throws(
      () => lifecycle.transitionTo('READY' as unknown as LifecycleState),
      isLifecycleTransitionInvalid
    );
    assert.equal(lifecycle.getState(), 'uninitialized');
  });

  it('application host reports the full ordered sequence during startup and shutdown', async () => {
    const host = createApplicationHost({
      configOverrides: { appName: 'lifecycle-contract-host', logLevel: 'error' },
    });

    const observed: LifecycleState[] = [];
    host.lifecycle.onStateChange((nextState) => {
      observed.push(nextState);
    });

    await host.start();
    await host.stop('lifecycle contract test');

    assert.deepEqual(observed, [
      'initializing',
      'initialized',
      'starting',
      'running',
      'stopping',
      'stopped',
    ]);
  });

  it('module manager reports shared lifecycle states and treats stopped as terminal', async () => {
    const manager = createModuleManager();
    assert.equal(manager.getState(), 'uninitialized');

    await manager.start();
    assert.equal(manager.getState(), 'running');

    await manager.stop();
    assert.equal(manager.getState(), 'stopped');

    await assert.rejects(async () => manager.start(), isLifecycleTransitionInvalid);
    assert.equal(manager.getState(), 'stopped');
  });

  it('module states refine the shared vocabulary with backend-only phases', async () => {
    const manager = createModuleManager();
    const moduleId = asModuleId('state-observer');
    const observed: ModuleLifecycleState[] = [];

    const observer: IClueModule = {
      metadata: {
        id: moduleId,
        name: 'StateObserver',
        version: asSemVer('1.0.0'),
        kind: 'backend',
        description: 'Records its own lifecycle state from inside each hook',
        capabilities: [],
        dependencies: [],
      },
      init: () => {
        observed.push(manager.getModuleState(moduleId));
      },
      activate: () => {
        observed.push(manager.getModuleState(moduleId));
      },
      deactivate: () => {
        observed.push(manager.getModuleState(moduleId));
      },
      dispose: () => {
        observed.push(manager.getModuleState(moduleId));
      },
    };

    await manager.registerModule(observer);
    observed.push(manager.getModuleState(moduleId));

    await manager.start();
    observed.push(manager.getModuleState(moduleId));

    await manager.stop();
    observed.push(manager.getModuleState(moduleId));

    assert.deepEqual(observed, [
      'uninitialized',
      'initializing',
      'activating',
      'active',
      'deactivating',
      'deactivated',
      'disposed',
    ]);

    for (const state of observed) {
      const isShared = (LIFECYCLE_STATES as ReadonlyArray<string>).includes(state);
      assert.ok(
        isShared || BACKEND_ONLY_MODULE_STATES.includes(state),
        `module state '${state}' must be a shared state or a backend-only phase`
      );
    }
  });
});
