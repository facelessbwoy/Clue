/**
 * Subscription models and handler types for the CLUE EventBus.
 */

import type { EventEnvelope } from '@clue/shared';

export type EventHandler<T = unknown> = (event: EventEnvelope<T>) => Promise<void> | void;

export interface Subscription<T = unknown> {
  readonly id: string;
  readonly topic: string;
  readonly handler: EventHandler<T>;
  unsubscribe(): void;
}
