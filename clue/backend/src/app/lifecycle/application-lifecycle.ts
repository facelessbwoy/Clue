/**
 * Application Lifecycle state machine for the CLUE platform.
 *
 * States:
 * CREATED -> INITIALIZING -> READY -> STOPPING -> STOPPED (and FAILED)
 */

import { ClueError, ErrorCode } from '@clue/shared';
import type { ILogger } from '../../core/logging/logger.js';

export type ApplicationState =
  | 'CREATED'
  | 'INITIALIZING'
  | 'READY'
  | 'STOPPING'
  | 'STOPPED'
  | 'FAILED';

export type StateChangeListener = (newState: ApplicationState, oldState: ApplicationState) => void;

const VALID_TRANSITIONS: Record<ApplicationState, ReadonlyArray<ApplicationState>> = {
  CREATED: ['INITIALIZING', 'FAILED'],
  INITIALIZING: ['READY', 'FAILED'],
  READY: ['STOPPING', 'FAILED'],
  STOPPING: ['STOPPED', 'FAILED'],
  STOPPED: [],
  FAILED: ['STOPPING', 'STOPPED'],
};

export class ApplicationLifecycle {
  private currentState: ApplicationState = 'CREATED';
  private readonly listeners = new Set<StateChangeListener>();
  private readonly logger?: ILogger | undefined;

  constructor(logger?: ILogger | undefined) {
    this.logger = logger?.child('ApplicationLifecycle');
  }

  getState(): ApplicationState {
    return this.currentState;
  }

  isReady(): boolean {
    return this.currentState === 'READY';
  }

  isStopped(): boolean {
    return this.currentState === 'STOPPED';
  }

  transitionTo(nextState: ApplicationState): void {
    const oldState = this.currentState;
    const allowed = VALID_TRANSITIONS[oldState];

    if (!allowed.includes(nextState)) {
      const errorMsg = `Invalid application lifecycle transition from '${oldState}' to '${nextState}'`;
      this.logger?.error(errorMsg);
      throw new ClueError({
        code: ErrorCode.LIFECYCLE_TRANSITION_INVALID,
        category: 'lifecycle',
        message: errorMsg,
        details: { currentState: oldState, targetState: nextState },
      });
    }

    this.currentState = nextState;
    this.logger?.info(`Application transitioned: ${oldState} -> ${nextState}`);

    for (const listener of this.listeners) {
      try {
        listener(nextState, oldState);
      } catch (err) {
        this.logger?.error('Error in lifecycle state change listener', err);
      }
    }
  }

  onStateChange(listener: StateChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
