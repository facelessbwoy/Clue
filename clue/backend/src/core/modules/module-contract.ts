/**
 * Canonical module contracts for backend subsystems in CLUE.
 */

import type { LifecycleState, ModuleMetadata } from '@clue/shared';
import type { IContainer } from '../container/container.js';
import type { IEventBus } from '../events/event-bus.js';
import type { ILogger } from '../logging/logger.js';

/**
 * Backend-only module phases.
 *
 * They refine the shared lifecycle vocabulary with the activation and disposal
 * detail that is internal to the backend module manager, and are never exposed
 * through @clue/shared.
 */
export type ModuleActivationState =
  | 'activating'
  | 'active'
  | 'deactivating'
  | 'deactivated'
  | 'disposed';

/**
 * Lifecycle state of a single backend module: the shared states a module passes
 * through, plus the backend-only activation and disposal phases.
 */
export type ModuleLifecycleState =
  | Extract<LifecycleState, 'uninitialized' | 'initializing' | 'initialized' | 'failed'>
  | ModuleActivationState;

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
