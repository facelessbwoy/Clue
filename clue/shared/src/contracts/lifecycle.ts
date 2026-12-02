/**
 * Application and component lifecycle contracts for CLUE.
 */

import type { Timestamp } from '../types/identifiers.js';

export type LifecycleState =
  | 'uninitialized'
  | 'initializing'
  | 'initialized'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'failed';

export interface LifecycleContext {
  readonly state: LifecycleState;
  readonly startedAt?: Timestamp | undefined;
  readonly environment: string;
}

export type LifecycleHook = (context: LifecycleContext) => Promise<void> | void;

export interface LifecycleContract {
  init(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  getState(): LifecycleState;
  onStateChange?(listener: (state: LifecycleState) => void): () => void;
}
