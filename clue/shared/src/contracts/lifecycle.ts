/**
 * Application and component lifecycle contracts for CLUE.
 *
 * This module is the single authoritative lifecycle vocabulary for the platform.
 * Every component that reports a lifecycle state (application hosts, runtimes,
 * module managers, composition roots) uses `LifecycleState` and must only make
 * transitions allowed by `LIFECYCLE_TRANSITIONS`.
 */

import type { Timestamp } from '../types/identifiers.js';

export const LIFECYCLE_STATES = [
  'uninitialized',
  'initializing',
  'initialized',
  'starting',
  'running',
  'stopping',
  'stopped',
  'failed',
] as const;

export type LifecycleState = (typeof LIFECYCLE_STATES)[number];

/**
 * Allowed transitions between lifecycle states.
 *
 * `stopped` is terminal. `failed` may only be left through an orderly shutdown.
 * A component whose `start()` both initializes and starts passes through
 * `initializing -> initialized -> starting -> running` within that call.
 * `stop()` may be called from `uninitialized`, so a component that was never
 * started still ends in `stopped` instead of staying in a usable-looking state.
 */
export const LIFECYCLE_TRANSITIONS: Readonly<
  Record<LifecycleState, ReadonlyArray<LifecycleState>>
> = Object.freeze({
  uninitialized: Object.freeze(['initializing', 'stopping', 'failed'] as const),
  initializing: Object.freeze(['initialized', 'failed'] as const),
  initialized: Object.freeze(['starting', 'stopping', 'failed'] as const),
  starting: Object.freeze(['running', 'failed'] as const),
  running: Object.freeze(['stopping', 'failed'] as const),
  stopping: Object.freeze(['stopped', 'failed'] as const),
  stopped: Object.freeze([] as const),
  failed: Object.freeze(['stopping', 'stopped'] as const),
});

/** Returns true when `to` may be entered directly from `from`. */
export function isValidLifecycleTransition(from: LifecycleState, to: LifecycleState): boolean {
  return LIFECYCLE_TRANSITIONS[from].includes(to);
}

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
