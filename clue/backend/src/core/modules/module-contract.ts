/**
 * Canonical module contracts for backend subsystems in CLUE.
 */

import type { ModuleMetadata } from '@clue/shared';
import type { IContainer } from '../container/container.js';
import type { IEventBus } from '../events/event-bus.js';
import type { ILogger } from '../logging/logger.js';

export type ModuleLifecycleState =
  | 'uninitialized'
  | 'initializing'
  | 'initialized'
  | 'activating'
  | 'active'
  | 'deactivating'
  | 'deactivated'
  | 'disposed'
  | 'failed';

export interface ModuleContext {
  readonly container: IContainer;
  readonly eventBus: IEventBus;
  readonly logger: ILogger;
  readonly metadata: ModuleMetadata;
}

export interface IClueModule {
  readonly metadata: ModuleMetadata;
  init?(context: ModuleContext): Promise<void> | void;
  activate?(context: ModuleContext): Promise<void> | void;
  deactivate?(context: ModuleContext): Promise<void> | void;
  dispose?(): Promise<void> | void;
}
