/**
 * Application Lifecycle state machine for the CLUE platform.
 *
 * Uses the authoritative lifecycle vocabulary and transition table from
 * @clue/shared (`LifecycleState`, `LIFECYCLE_TRANSITIONS`).
 */

import { ClueError, ErrorCode, isValidLifecycleTransition, type LifecycleState } from '@clue/shared';
import type { ILogger } from '../../core/logging/logger.js';

export type StateChangeListener = (newState: LifecycleState, oldState: LifecycleState) => void;

export class ApplicationLifecycle {
  private currentState: LifecycleState = 'uninitialized';
  private readonly listeners = new Set<StateChangeListener>();
  private readonly logger?: ILogger | undefined;

  constructor(logger?: ILogger | undefined) {
    this.logger = logger?.child('ApplicationLifecycle');
  }

  getState(): LifecycleState {
    return this.currentState;
  }

  isReady(): boolean {
    return this.currentState === 'running';
  }

  isStopped(): boolean {
    return this.currentState === 'stopped';
  }

  transitionTo(nextState: LifecycleState): void {
    const oldState = this.currentState;

    if (!isValidLifecycleTransition(oldState, nextState)) {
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
