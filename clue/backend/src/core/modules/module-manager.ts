/**
 * Central module manager coordinating registration, resolution, and lifecycle operations.
 */

import {
  ClueError,
  ErrorCode,
  isValidLifecycleTransition,
  type LifecycleState,
  type ModuleId,
} from '@clue/shared';
import type { IContainer } from '../container/container.js';
import type { IEventBus } from '../events/event-bus.js';
import { NoOpLogger, type ILogger } from '../logging/logger.js';
import type { ModuleRegistry } from '../registry/registry.js';
import { DependencyResolver } from './dependency-resolver.js';
import {
  ModuleLifecycleManager,
  type ModuleCleanupFailure,
} from './lifecycle-manager.js';
import type { IClueModule, ModuleContext, ModuleLifecycleState } from './module-contract.js';

export class ModuleManager {
  private readonly modules = new Map<string, IClueModule>();
  private readonly lifecycleManager: ModuleLifecycleManager;
  private readonly registry: ModuleRegistry;
  private readonly container: IContainer;
  private readonly eventBus: IEventBus;
  private readonly logger: ILogger;

  private orderedModules: IClueModule[] = [];
  private state: LifecycleState = 'uninitialized';

  constructor(
    registry: ModuleRegistry,
    container: IContainer,
    eventBus: IEventBus,
    logger?: ILogger | undefined
  ) {
    this.registry = registry;
    this.container = container;
    this.eventBus = eventBus;
    this.logger = logger ? logger.child('ModuleManager') : new NoOpLogger();
    this.lifecycleManager = new ModuleLifecycleManager(this.logger);
  }

  getState(): LifecycleState {
    return this.state;
  }

  private transitionTo(nextState: LifecycleState): void {
    if (!isValidLifecycleTransition(this.state, nextState)) {
      throw ClueError.lifecycle(
        `Invalid module manager lifecycle transition from '${this.state}' to '${nextState}'`
      );
    }
    this.state = nextState;
  }

  async registerModule(module: IClueModule): Promise<void> {
    // 1. Register with ModuleRegistry (validates metadata and prevents duplicates)
    await this.registry.register(module.metadata);

    // 2. Store in local module store
    this.modules.set(module.metadata.id, module);
    this.logger.debug(`Module '${module.metadata.id}' registered`);
  }

  getModule(id: ModuleId | string): IClueModule | undefined {
    return this.modules.get(id);
  }

  getModuleState(id: ModuleId | string): ModuleLifecycleState {
    return this.lifecycleManager.getModuleState(id);
  }

  getOrderedModules(): ReadonlyArray<IClueModule> {
    return this.orderedModules;
  }

  getCleanupFailures(): ReadonlyArray<ModuleCleanupFailure> {
    return this.lifecycleManager.getCleanupFailures();
  }

  async start(): Promise<void> {
    if (this.state === 'running') {
      return;
    }

    // Rejects a restart from a terminal or failed state before any work is done.
    this.transitionTo('initializing');
    this.orderedModules = [];

    const allModules = Array.from(this.modules.values());

    const contextFactory = (mod: IClueModule): ModuleContext => ({
      container: this.container,
      eventBus: this.eventBus,
      logger: this.logger.child(mod.metadata.id),
      metadata: mod.metadata,
    });

    try {
      // 1. Resolve deterministic dependency order and detect cycles/missing deps
      this.orderedModules = DependencyResolver.resolveOrder(allModules);
      this.logger.info(
        `Resolved startup order for ${this.orderedModules.length} module(s): [${this.orderedModules.map((m) => m.metadata.id).join(', ')}]`
      );

      // 2. Initialize in dependency order (with auto-rollback on failure)
      await this.lifecycleManager.initialize(this.orderedModules, contextFactory);
      this.transitionTo('initialized');
      this.transitionTo('starting');

      // 3. Activate in dependency order (with auto-rollback on failure)
      await this.lifecycleManager.activate(this.orderedModules, contextFactory);

      // 4. Update status in registry ONLY after activation has succeeded
      for (const mod of this.orderedModules) {
        this.registry.updateStatus(mod.metadata.id, 'active');
      }

      this.transitionTo('running');
    } catch (startupError) {
      this.transitionTo('failed');

      // Ensure registry reflects actual non-active state for rolled-back modules
      for (const mod of this.orderedModules) {
        const modState = this.lifecycleManager.getModuleState(mod.metadata.id);
        if (modState === 'failed' || modState === 'disposed' || modState === 'deactivated') {
          try {
            this.registry.updateStatus(mod.metadata.id, 'disabled');
          } catch {
            // Ignore if already in non-active status
          }
        }
      }

      throw startupError;
    }
  }

  async stop(): Promise<void> {
    if (this.state === 'stopped') {
      return;
    }

    this.transitionTo('stopping');

    const contextFactory = (mod: IClueModule): ModuleContext => ({
      container: this.container,
      eventBus: this.eventBus,
      logger: this.logger.child(mod.metadata.id),
      metadata: mod.metadata,
    });

    try {
      // 1. Deactivate in reverse dependency order (skips un-activated modules)
      const deactivateFailures = await this.lifecycleManager.deactivate(
        this.orderedModules,
        contextFactory
      );

      // 2. Dispose in reverse dependency order (skips un-initialized or already disposed modules)
      const disposeFailures = await this.lifecycleManager.dispose(this.orderedModules);

      for (const mod of this.orderedModules) {
        try {
          this.registry.updateStatus(mod.metadata.id, 'disabled');
        } catch {
          // Ignore if module was not registered
        }
      }

      const allFailures = [...deactivateFailures, ...disposeFailures];
      if (allFailures.length > 0) {
        throw new ClueError({
          code: ErrorCode.SHUTDOWN_FAILED,
          category: 'lifecycle',
          message: `Module shutdown encountered ${allFailures.length} cleanup failure(s)`,
          details: {
            cleanupFailures: allFailures.map(
              ({ moduleId, operation, message, errorCode, timestamp }) => ({
                moduleId,
                operation,
                message,
                ...(errorCode !== undefined ? { errorCode } : {}),
                timestamp,
              })
            ),
          },
        });
      }

      this.transitionTo('stopped');
    } catch (stopError) {
      this.transitionTo('failed');
      throw stopError;
    }
  }
}
