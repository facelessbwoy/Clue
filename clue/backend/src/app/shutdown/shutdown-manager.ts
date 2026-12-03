/**
 * Graceful shutdown manager executing cleanup hooks with timeout and idempotency.
 */

import type { ILogger } from '../../core/logging/logger.js';
import type { ApplicationLifecycle } from '../lifecycle/application-lifecycle.js';

export type ShutdownHook = (reason: string) => Promise<void> | void;

export class ShutdownManager {
  private readonly hooks: ShutdownHook[] = [];
  private readonly lifecycle: ApplicationLifecycle;
  private readonly timeoutMs: number;
  private readonly logger?: ILogger | undefined;

  private shutdownPromise: Promise<void> | null = null;
  private isShuttingDown = false;

  constructor(
    lifecycle: ApplicationLifecycle,
    timeoutMs = 5000,
    logger?: ILogger | undefined
  ) {
    this.lifecycle = lifecycle;
    this.timeoutMs = timeoutMs;
    this.logger = logger?.child('ShutdownManager');
  }

  addHook(hook: ShutdownHook): () => void {
    this.hooks.push(hook);
    return () => {
      const idx = this.hooks.indexOf(hook);
      if (idx !== -1) {
        this.hooks.splice(idx, 1);
      }
    };
  }

  /**
   * Initiates graceful shutdown.
   * Idempotent: Subsequent calls return the active shutdown promise.
   */
  async shutdown(reason = 'Normal shutdown'): Promise<void> {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }

    this.isShuttingDown = true;
    this.shutdownPromise = this.executeShutdown(reason);
    return this.shutdownPromise;
  }

  isInProgress(): boolean {
    return this.isShuttingDown;
  }

  private async executeShutdown(reason: string): Promise<void> {
    this.logger?.info(`Initiating graceful shutdown: ${reason}`);

    if (this.lifecycle.getState() !== 'stopped') {
      try {
        this.lifecycle.transitionTo('stopping');
      } catch (err) {
        this.logger?.warn('Lifecycle already in stopping/failed state', { error: err });
      }
    }

    // Execute hooks in LIFO order with timeout protection
    const hooksToExecute = [...this.hooks].reverse();

    const shutdownTasks = async () => {
      for (const hook of hooksToExecute) {
        try {
          await hook(reason);
        } catch (hookErr) {
          this.logger?.error('Error executing shutdown hook', hookErr);
        }
      }
    };

    let timeoutId: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<void>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error(`Graceful shutdown timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
    });

    try {
      await Promise.race([shutdownTasks(), timeoutPromise]);
    } catch (error) {
      this.logger?.error('Graceful shutdown encountered error or timed out', error);
    } finally {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      try {
        this.lifecycle.transitionTo('stopped');
      } catch (err) {
        this.logger?.warn('Lifecycle state transition to stopped failed', { error: err });
      }
      this.logger?.info('Graceful shutdown sequence completed');
    }
  }
}
