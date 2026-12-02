/**
 * Module lifecycle manager enforcing deterministic state transitions, failure isolation, and rollbacks.
 */

import { ClueError, ErrorCode } from '@clue/shared';
import type { ILogger } from '../logging/logger.js';
import type { IClueModule, ModuleContext, ModuleLifecycleState } from './module-contract.js';

export type CleanupOperation = 'deactivate' | 'dispose';

export interface SerializedCleanupFailure {
  readonly moduleId: string;
  readonly operation: CleanupOperation;
  readonly message: string;
  readonly errorCode?: string | undefined;
  readonly timestamp: number;
}

export interface ModuleCleanupFailure extends SerializedCleanupFailure {
  readonly cause: unknown;
}

function buildCleanupFailure(
  moduleId: string,
  operation: CleanupOperation,
  error: unknown
): ModuleCleanupFailure {
  const message = error instanceof Error ? error.message : String(error);
  const errorCode = error instanceof ClueError ? error.code : undefined;

  return {
    moduleId,
    operation,
    message,
    ...(errorCode !== undefined ? { errorCode } : {}),
    timestamp: Date.now(),
    cause: error,
  };
}

function toSerializedFailures(
  failures: ReadonlyArray<ModuleCleanupFailure>
): SerializedCleanupFailure[] {
  return failures.map(({ moduleId, operation, message, errorCode, timestamp }) => ({
    moduleId,
    operation,
    message,
    ...(errorCode !== undefined ? { errorCode } : {}),
    timestamp,
  }));
}

export class ModuleLifecycleManager {
  private readonly states = new Map<string, ModuleLifecycleState>();
  private readonly disposeAttempted = new Set<string>();
  private readonly cleanupFailures: ModuleCleanupFailure[] = [];
  private readonly logger?: ILogger | undefined;

  constructor(logger?: ILogger | undefined) {
    this.logger = logger?.child('ModuleLifecycleManager');
  }

  getModuleState(moduleId: string): ModuleLifecycleState {
    return this.states.get(moduleId) ?? 'uninitialized';
  }

  setModuleState(moduleId: string, state: ModuleLifecycleState): void {
    this.states.set(moduleId, state);
  }

  getCleanupFailures(): ReadonlyArray<ModuleCleanupFailure> {
    return this.cleanupFailures;
  }

  /**
   * Initializes modules in dependency order.
   * On failure:
   * 1. Attempts best-effort cleanup of the failing module.
   * 2. Rolls back previously initialized modules in reverse dependency order.
   * 3. Never disposes modules that have not entered initialization.
   * 4. Preserves the original initialization error while attaching secondary cleanup failures.
   */
  async initialize(
    orderedModules: ReadonlyArray<IClueModule>,
    contextFactory: (mod: IClueModule) => ModuleContext
  ): Promise<void> {
    const initializedModules: IClueModule[] = [];

    for (const mod of orderedModules) {
      const id = mod.metadata.id;
      this.states.set(id, 'initializing');
      this.logger?.debug(`Initializing module '${id}'`);

      try {
        if (mod.init) {
          await mod.init(contextFactory(mod));
        }
        this.states.set(id, 'initialized');
        initializedModules.push(mod);
      } catch (error) {
        this.logger?.error(`Initialization failed for module '${id}' - starting rollback`, error);

        const cycleFailures: ModuleCleanupFailure[] = [];

        // 1. Best-effort cleanup of the partially initialized failing module
        this.disposeAttempted.add(id);
        try {
          if (mod.dispose) {
            await mod.dispose();
          }
        } catch (cleanupErr) {
          this.logger?.error(`Error disposing partially initialized module '${id}'`, cleanupErr);
          const failure = buildCleanupFailure(id, 'dispose', cleanupErr);
          cycleFailures.push(failure);
          this.cleanupFailures.push(failure);
        }
        this.states.set(id, 'failed');

        // 2. Roll back previously initialized modules in reverse dependency order
        await this.rollbackInitialized(initializedModules, cycleFailures);

        throw new ClueError({
          code: ErrorCode.INITIALIZATION_FAILED,
          category: 'lifecycle',
          message: `Module '${id}' failed to initialize: ${error instanceof Error ? error.message : String(error)}`,
          details: {
            moduleId: id,
            ...(cycleFailures.length > 0
              ? { cleanupFailures: toSerializedFailures(cycleFailures) }
              : {}),
          },
          cause: error,
        });
      }
    }
  }

  /**
   * Activates initialized modules in dependency order.
   * On failure:
   * 1. Identifies the failing module and attempts cleanup on it.
   * 2. Deactivates successfully activated modules in reverse activation order.
   * 3. Disposes initialized modules in reverse initialization order.
   * 4. Never touches uninitialized modules.
   * 5. Preserves the original activation error while attaching secondary cleanup failures.
   */
  async activate(
    orderedModules: ReadonlyArray<IClueModule>,
    contextFactory: (mod: IClueModule) => ModuleContext
  ): Promise<void> {
    const activatedModules: IClueModule[] = [];

    for (const mod of orderedModules) {
      const id = mod.metadata.id;
      this.states.set(id, 'activating');
      this.logger?.debug(`Activating module '${id}'`);

      try {
        if (mod.activate) {
          await mod.activate(contextFactory(mod));
        }
        this.states.set(id, 'active');
        activatedModules.push(mod);
      } catch (error) {
        this.logger?.error(`Activation failed for module '${id}' - starting rollback`, error);

        const cycleFailures: ModuleCleanupFailure[] = [];

        // 1. Attempt cleanup of the partially activated module
        try {
          if (mod.deactivate) {
            await mod.deactivate(contextFactory(mod));
          }
        } catch (deactErr) {
          this.logger?.error(`Error deactivating partially activated module '${id}'`, deactErr);
          const failure = buildCleanupFailure(id, 'deactivate', deactErr);
          cycleFailures.push(failure);
          this.cleanupFailures.push(failure);
        }

        this.disposeAttempted.add(id);
        try {
          if (mod.dispose) {
            await mod.dispose();
          }
        } catch (dispErr) {
          this.logger?.error(`Error disposing failing module '${id}'`, dispErr);
          const failure = buildCleanupFailure(id, 'dispose', dispErr);
          cycleFailures.push(failure);
          this.cleanupFailures.push(failure);
        }
        this.states.set(id, 'failed');

        // 2. Deactivate successfully activated modules in reverse activation order
        await this.rollbackActivated(activatedModules, contextFactory, cycleFailures);

        // 3. Dispose initialized modules (only those that actually initialized and haven't been disposed)
        const initializedToDispose = orderedModules.filter((m) => {
          const mId = m.metadata.id;
          if (mId === id || this.disposeAttempted.has(mId)) {
            return false;
          }
          const st = this.states.get(mId);
          return st === 'initialized' || st === 'deactivated' || st === 'failed';
        });

        await this.rollbackInitialized(initializedToDispose, cycleFailures);

        throw new ClueError({
          code: ErrorCode.INITIALIZATION_FAILED,
          category: 'lifecycle',
          message: `Module '${id}' failed to activate: ${error instanceof Error ? error.message : String(error)}`,
          details: {
            moduleId: id,
            ...(cycleFailures.length > 0
              ? { cleanupFailures: toSerializedFailures(cycleFailures) }
              : {}),
          },
          cause: error,
        });
      }
    }
  }

  /**
   * Deactivates modules in reverse dependency order.
   * Only modules in 'active' state are deactivated.
   * Returns any structured cleanup failures without halting remaining deactivations.
   */
  async deactivate(
    orderedModules: ReadonlyArray<IClueModule>,
    contextFactory: (mod: IClueModule) => ModuleContext
  ): Promise<ReadonlyArray<ModuleCleanupFailure>> {
    const reversed = [...orderedModules].reverse();
    const failures: ModuleCleanupFailure[] = [];

    for (const mod of reversed) {
      const id = mod.metadata.id;
      const currentState = this.states.get(id);

      if (currentState !== 'active') {
        continue;
      }

      this.states.set(id, 'deactivating');
      this.logger?.debug(`Deactivating module '${id}'`);

      try {
        if (mod.deactivate) {
          await mod.deactivate(contextFactory(mod));
        }
        this.states.set(id, 'deactivated');
      } catch (error) {
        this.states.set(id, 'failed');
        this.logger?.error(`Error during deactivation of module '${id}'`, error);
        const failure = buildCleanupFailure(id, 'deactivate', error);
        failures.push(failure);
        this.cleanupFailures.push(failure);
      }
    }

    return failures;
  }

  /**
   * Disposes modules in reverse dependency order.
   * Modules that were never initialized or already had disposal attempted are skipped (prevents double-disposal).
   * Returns any structured cleanup failures without halting remaining disposals.
   */
  async dispose(
    orderedModules: ReadonlyArray<IClueModule>
  ): Promise<ReadonlyArray<ModuleCleanupFailure>> {
    const reversed = [...orderedModules].reverse();
    const failures: ModuleCleanupFailure[] = [];

    for (const mod of reversed) {
      const id = mod.metadata.id;
      const currentState = this.states.get(id);

      if (
        !currentState ||
        currentState === 'uninitialized' ||
        currentState === 'disposed' ||
        this.disposeAttempted.has(id)
      ) {
        continue;
      }

      this.disposeAttempted.add(id);
      this.logger?.debug(`Disposing module '${id}'`);

      try {
        if (mod.dispose) {
          await mod.dispose();
        }
        if (currentState !== 'failed') {
          this.states.set(id, 'disposed');
        }
      } catch (error) {
        this.states.set(id, 'failed');
        this.logger?.error(`Error during disposal of module '${id}'`, error);
        const failure = buildCleanupFailure(id, 'dispose', error);
        failures.push(failure);
        this.cleanupFailures.push(failure);
      }
    }

    return failures;
  }

  private async rollbackInitialized(
    modules: ReadonlyArray<IClueModule>,
    cycleFailures: ModuleCleanupFailure[]
  ): Promise<void> {
    const reversed = [...modules].reverse();
    for (const mod of reversed) {
      const id = mod.metadata.id;
      if (this.disposeAttempted.has(id)) {
        continue;
      }
      this.disposeAttempted.add(id);

      const previousState = this.states.get(id);
      try {
        if (mod.dispose) {
          await mod.dispose();
        }
        if (previousState !== 'failed') {
          this.states.set(id, 'disposed');
        }
      } catch (cleanupErr) {
        this.states.set(id, 'failed');
        this.logger?.error(`Rollback disposal error on module '${id}'`, cleanupErr);
        const failure = buildCleanupFailure(id, 'dispose', cleanupErr);
        cycleFailures.push(failure);
        this.cleanupFailures.push(failure);
      }
    }
  }

  private async rollbackActivated(
    modules: ReadonlyArray<IClueModule>,
    contextFactory: (mod: IClueModule) => ModuleContext,
    cycleFailures: ModuleCleanupFailure[]
  ): Promise<void> {
    const reversed = [...modules].reverse();
    for (const mod of reversed) {
      const id = mod.metadata.id;
      try {
        if (mod.deactivate) {
          await mod.deactivate(contextFactory(mod));
        }
        this.states.set(id, 'deactivated');
      } catch (deactivateErr) {
        this.states.set(id, 'failed');
        this.logger?.error(`Rollback deactivation error on module '${id}'`, deactivateErr);
        const failure = buildCleanupFailure(id, 'deactivate', deactivateErr);
        cycleFailures.push(failure);
        this.cleanupFailures.push(failure);
      }
    }
  }
}
