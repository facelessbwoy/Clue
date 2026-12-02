/**
 * Standardized event envelope contracts for CLUE.
 */

import type { CorrelationId, Timestamp, UUID } from '../types/identifiers.js';

export type EventPriority = 'low' | 'normal' | 'high' | 'critical';

export interface EventEnvelope<T = unknown> {
  readonly id: UUID;
  readonly topic: string;
  readonly source: string;
  readonly timestamp: Timestamp;
  readonly priority: EventPriority;
  readonly correlationId?: CorrelationId | undefined;
  readonly payload: T;
}

export interface EventPublisherContract {
  publish<T>(event: EventEnvelope<T>): Promise<void>;
}

export interface EventSubscriberContract {
  subscribe<T>(topic: string, handler: (event: EventEnvelope<T>) => Promise<void> | void): () => void;
}
