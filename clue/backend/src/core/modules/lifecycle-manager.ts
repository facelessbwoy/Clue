/**
 * Module lifecycle manager enforcing deterministic state transitions, failure isolation, and rollbacks.
 */

import { ClueError, ErrorCode } from '@clue/shared';
import type { ILogger } from '../logging/logger.js';
import type { IClueModule, ModuleContext, ModuleLifecycleState } from './module-contract.js';

export class ModuleLifecycleManager {
  private readonly states = new Map<string, ModuleLifecycleState>();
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

  /**
   * Initializes modules in dependency order.
   * On failure:
   * 1. Attempts best-effort cleanup of the failing module.
   * 2. Rolls back previously initialized modules in reverse dependency order.
   * 3. Never disposes modules that have not entered initialization.
   * 4. Preserves the original initialization error.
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

        // 1. Best-effort cleanup of the partially initialized failing module
        try {
          if (mod.dispose) {
            await mod.dispose();
          }
        } catch (cleanupErr) {
          this.logger?.error(`Error disposing partially initialized module '${id}'`, cleanupErr);
        }
        this.states.set(id, 'failed');

        // 2. Roll back previously initialized modules in reverse dependency order
        await this.rollbackInitialized(initializedModules);

        throw new ClueError({
          code: ErrorCode.INITIALIZATION_FAILED,
          category: 'lifecycle',
          message: `Module '${id}' failed to initialize: ${error instanceof Error ? error.message : String(error)}`,
          details: { moduleId: id },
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
   * 5. Preserves the original activation error.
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

        // 1. Attempt cleanup of the partially activated module
        try {
          if (mod.deactivate) {
            await mod.deactivate(contextFactory(mod));
          }
        } catch (deactErr) {
          this.logger?.error(`Error deactivating partially activated module '${id}'`, deactErr);
        }
        try {
          if (mod.dispose) {
            await mod.dispose();
          }
        } catch (dispErr) {
          this.logger?.error(`Error disposing failing module '${id}'`, dispErr);
        }
        this.states.set(id, 'failed');

        // 2. Deactivate successfully activated modules in reverse activation order
        await this.rollbackActivated(activatedModules, contextFactory);

        // 3. Dispose initialized modules (only those that actually entered/completed initialization)
        const initializedToDispose = orderedModules.filter((m) => {
          if (m === mod) return false; // already disposed above
          const st = this.states.get(m.metadata.id);
          return st === 'initialized' || st === 'deactivated';
        });

        await this.rollbackInitialized(initializedToDispose);

        throw new ClueError({
          code: ErrorCode.INITIALIZATION_FAILED,
          category: 'lifecycle',
          message: `Module '${id}' failed to activate: ${error instanceof Error ? error.message : String(error)}`,
          details: { moduleId: id },
          cause: error,
        });
      }
    }
  }

  /**
   * Deactivates modules in reverse dependency order.
   * Only modules in 'active' state are deactivated.
   */
  async deactivate(
    orderedModules: ReadonlyArray<IClueModule>,
    contextFactory: (mod: IClueModule) => ModuleContext
  ): Promise<void> {
    const reversed = [...orderedModules].reverse();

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
      }
    }
  }

  /**
   * Disposes modules in reverse dependency order.
   * Modules that were never initialized or are already disposed are skipped (prevents double-disposal).
   */
  async dispose(orderedModules: ReadonlyArray<IClueModule>): Promise<void> {
    const reversed = [...orderedModules].reverse();

    for (const mod of reversed) {
      const id = mod.metadata.id;
      const currentState = this.states.get(id);

      if (!currentState || currentState === 'uninitialized' || currentState === 'disposed') {
        continue;
      }

      this.logger?.debug(`Disposing module '${id}'`);

      try {
        if (mod.dispose) {
          await mod.dispose();
        }
        this.states.set(id, 'disposed');
      } catch (error) {
        this.states.set(id, 'failed');
        this.logger?.error(`Error during disposal of module '${id}'`, error);
      }
    }
  }

  private async rollbackInitialized(modules: ReadonlyArray<IClueModule>): Promise<void> {
    const reversed = [...modules].reverse();
    for (const mod of reversed) {
      const id = mod.metadata.id;
      try {
        if (mod.dispose) {
          await mod.dispose();
        }
        this.states.set(id, 'disposed');
      } catch (cleanupErr) {
        this.logger?.error(`Rollback disposal error on module '${id}'`, cleanupErr);
      }
    }
  }

  private async rollbackActivated(
    modules: ReadonlyArray<IClueModule>,
    contextFactory: (mod: IClueModule) => ModuleContext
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
        this.logger?.error(`Rollback deactivation error on module '${id}'`, deactivateErr);
      }
    }
  }
}
