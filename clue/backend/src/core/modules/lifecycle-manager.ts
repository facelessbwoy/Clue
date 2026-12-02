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

  /**
   * Initializes modules in dependency order.
   * On failure, rolls back previously initialized modules in reverse order.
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
        this.states.set(id, 'failed');
        this.logger?.error(`Initialization failed for module '${id}' - starting rollback`, error);

        // Roll back already initialized modules in reverse order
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
   * On failure, rolls back activated modules (deactivate) and initialized modules (dispose) in reverse order.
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
        this.states.set(id, 'failed');
        this.logger?.error(`Activation failed for module '${id}' - starting rollback`, error);

        // Roll back activated modules
        await this.rollbackActivated(activatedModules, contextFactory);
        // Roll back all initialized modules
        await this.rollbackInitialized(orderedModules);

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
   */
  async dispose(orderedModules: ReadonlyArray<IClueModule>): Promise<void> {
    const reversed = [...orderedModules].reverse();

    for (const mod of reversed) {
      const id = mod.metadata.id;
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
