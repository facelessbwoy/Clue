/**
 * @clue/frontend
 *
 * Frontend presentation and UI foundation for CLUE.
 * Interacts with backend exclusively via shared contracts and client-server boundaries.
 */

import {
  type ModuleMetadata,
  type LifecycleContract,
  type LifecycleState,
  type SystemHealthReport,
  type HealthReporterContract,
  asModuleId,
  asSemVer,
  asTimestamp,
  ClueError,
  isValidLifecycleTransition,
} from '@clue/shared';

export const FRONTEND_MODULE_METADATA: ModuleMetadata = {
  id: asModuleId('frontend.ui'),
  name: '@clue/frontend',
  version: asSemVer('0.1.0'),
  kind: 'frontend',
  description: 'User interface and presentation client for CLUE',
  capabilities: [
    {
      name: 'presentation-rendering',
      version: '0.1.0',
      description: 'Manages user interaction and UI rendering state',
    },
  ],
  dependencies: ['@clue/shared'],
};

export class FrontendRuntime implements LifecycleContract, HealthReporterContract {
  private state: LifecycleState = 'uninitialized';
  private readonly startedAt: number = Date.now();

  async init(): Promise<void> {
    this.transitionTo('initializing');
    this.transitionTo('initialized');
  }

  async start(): Promise<void> {
    this.transitionTo('starting');
    this.transitionTo('running');
  }

  async stop(): Promise<void> {
    if (this.state === 'stopped') {
      return;
    }
    this.transitionTo('stopping');
    this.transitionTo('stopped');
  }

  getState(): LifecycleState {
    return this.state;
  }

  async check(): Promise<SystemHealthReport> {
    const isRunning = this.state === 'running';
    return {
      status: isRunning ? 'healthy' : 'degraded',
      timestamp: asTimestamp(Date.now()),
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      components: {
        frontend: {
          name: 'frontend.ui',
          status: isRunning ? 'healthy' : 'degraded',
          timestamp: asTimestamp(Date.now()),
        },
      },
    };
  }

  private transitionTo(nextState: LifecycleState): void {
    if (!isValidLifecycleTransition(this.state, nextState)) {
      throw ClueError.lifecycle(
        `Invalid frontend runtime lifecycle transition from '${this.state}' to '${nextState}'`
      );
    }
    this.state = nextState;
  }
}
