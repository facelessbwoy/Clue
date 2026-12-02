/**
 * Central module manager coordinating registration, resolution, and lifecycle operations.
 */

import type { ModuleId } from '@clue/shared';
import type { IContainer } from '../container/container.js';
import type { IEventBus } from '../events/event-bus.js';
import type { ILogger } from '../logging/logger.js';
import type { ModuleRegistry } from '../registry/registry.js';
import { DependencyResolver } from './dependency-resolver.js';
import { ModuleLifecycleManager } from './lifecycle-manager.js';
import type { IClueModule, ModuleContext, ModuleLifecycleState } from './module-contract.js';

export class ModuleManager {
  private readonly modules = new Map<string, IClueModule>();
  private readonly lifecycleManager: ModuleLifecycleManager;
  private readonly registry: ModuleRegistry;
  private readonly container: IContainer;
  private readonly eventBus: IEventBus;
  private readonly logger?: ILogger | undefined;

  private orderedModules: IClueModule[] = [];
  private isStarted = false;

  constructor(
    registry: ModuleRegistry,
    container: IContainer,
    eventBus: IEventBus,
    logger?: ILogger | undefined
  ) {
    this.registry = registry;
    this.container = container;
    this.eventBus = eventBus;
    this.logger = logger?.child('ModuleManager');
    this.lifecycleManager = new ModuleLifecycleManager(logger);
  }

  async registerModule(module: IClueModule): Promise<void> {
    // 1. Register with the ModuleRegistry (validates metadata and prevents duplicates)
    await this.registry.register(module.metadata);

    // 2. Store in local module store
    this.modules.set(module.metadata.id, module);
    this.logger?.debug(`Module '${module.metadata.id}' registered`);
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

  async start(): Promise<void> {
    if (this.isStarted) {
      return;
    }

    const allModules = Array.from(this.modules.values());

    // 1. Resolve deterministic dependency order and detect cycles/missing deps
    this.orderedModules = DependencyResolver.resolveOrder(allModules);
    this.logger?.info(
      `Resolved startup order for ${this.orderedModules.length} module(s): [${this.orderedModules.map((m) => m.metadata.id).join(', ')}]`
    );

    const contextFactory = (mod: IClueModule): ModuleContext => ({
      container: this.container,
      eventBus: this.eventBus,
      logger: (this.logger ?? { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => ({} as any) } as unknown as ILogger).child(mod.metadata.id),
      metadata: mod.metadata,
    });

    // 2. Initialize in dependency order (with auto-rollback on failure)
    await this.lifecycleManager.initialize(this.orderedModules, contextFactory);

    // Update status in registry
    for (const mod of this.orderedModules) {
      this.registry.updateStatus(mod.metadata.id, 'active');
    }

    // 3. Activate in dependency order (with auto-rollback on failure)
    await this.lifecycleManager.activate(this.orderedModules, contextFactory);

    this.isStarted = true;
  }

  async stop(): Promise<void> {
    if (!this.isStarted) {
      return;
    }

    const contextFactory = (mod: IClueModule): ModuleContext => ({
      container: this.container,
      eventBus: this.eventBus,
      logger: (this.logger ?? { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => ({} as any) } as unknown as ILogger).child(mod.metadata.id),
      metadata: mod.metadata,
    });

    // 1. Deactivate in reverse dependency order
    await this.lifecycleManager.deactivate(this.orderedModules, contextFactory);

    // 2. Dispose in reverse dependency order
    await this.lifecycleManager.dispose(this.orderedModules);

    for (const mod of this.orderedModules) {
      this.registry.updateStatus(mod.metadata.id, 'disabled');
    }

    this.isStarted = false;
  }
}
