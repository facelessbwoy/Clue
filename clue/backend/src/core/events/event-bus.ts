/**
 * Typed internal EventBus for CLUE.
 *
 * Delivery Semantics:
 * - Asynchronous: Handlers are executed concurrently via Promise.allSettled().
 * - Isolated: A failure in one subscriber handler does NOT prevent or cancel execution
 *   of other subscribers registered for the same topic.
 * - Validated: All published events must conform to the shared eventEnvelopeSchema.
 */

import {
  eventEnvelopeSchema,
  ClueError,
  ErrorCode,
  type EventEnvelope,
  type EventPublisherContract,
  type EventSubscriberContract,
} from '@clue/shared';
import type { ILogger } from '../logging/logger.js';
import type { EventHandler } from './subscriptions.js';

export interface IEventBus extends EventPublisherContract, EventSubscriberContract {
  publish<T>(event: EventEnvelope<T>): Promise<void>;
  subscribe<T>(topic: string, handler: EventHandler<T>): () => void;
  subscriberCount(topic?: string): number;
  clear(): void;
}

export class EventBus implements IEventBus {
  private readonly subscriptions = new Map<string, Map<string, EventHandler<unknown>>>();
  private readonly logger?: ILogger | undefined;
  private subscriptionCounter = 0;

  constructor(logger?: ILogger | undefined) {
    this.logger = logger?.child('EventBus');
  }

  async publish<T>(event: EventEnvelope<T>): Promise<void> {
    // 1. Validate envelope integrity
    const validation = eventEnvelopeSchema.safeParse(event);
    if (!validation.success) {
      const errorMsg = `Invalid event envelope: ${validation.error.issues.map((i) => i.message).join(', ')}`;
      this.logger?.warn(errorMsg, { eventId: event.id, topic: event.topic });
      throw new ClueError({
        code: ErrorCode.VALIDATION_ERROR,
        category: 'validation',
        message: errorMsg,
        details: { issues: validation.error.issues },
      });
    }

    this.logger?.debug(`Publishing event '${event.topic}'`, {
      eventId: event.id,
      source: event.source,
      priority: event.priority,
    }, event.correlationId);

    // 2. Identify matching handlers (exact topic match + wildcard '*' subscribers)
    const matchingHandlers: EventHandler<unknown>[] = [];

    const exactHandlers = this.subscriptions.get(event.topic);
    if (exactHandlers) {
      matchingHandlers.push(...exactHandlers.values());
    }

    const wildcardHandlers = this.subscriptions.get('*');
    if (wildcardHandlers) {
      matchingHandlers.push(...wildcardHandlers.values());
    }

    if (matchingHandlers.length === 0) {
      return;
    }

    // 3. Dispatch concurrently with strict error isolation
    const executionPromises = matchingHandlers.map(async (handler) => {
      try {
        await handler(event as EventEnvelope<unknown>);
      } catch (error) {
        this.logger?.error(
          `Subscriber error handling event '${event.topic}' [${event.id}]`,
          error,
          { topic: event.topic, eventId: event.id },
          event.correlationId
        );
      }
    });

    await Promise.allSettled(executionPromises);
  }

  subscribe<T>(topic: string, handler: EventHandler<T>): () => void {
    if (!topic || typeof topic !== 'string') {
      throw new ClueError({
        code: ErrorCode.VALIDATION_ERROR,
        category: 'validation',
        message: 'Subscription topic must be a non-empty string',
      });
    }

    const subId = `sub_${++this.subscriptionCounter}`;

    if (!this.subscriptions.has(topic)) {
      this.subscriptions.set(topic, new Map());
    }

    const topicMap = this.subscriptions.get(topic)!;
    topicMap.set(subId, handler as EventHandler<unknown>);

    let isUnsubscribed = false;
    return () => {
      if (isUnsubscribed) return;
      isUnsubscribed = true;

      const currentMap = this.subscriptions.get(topic);
      if (currentMap) {
        currentMap.delete(subId);
        if (currentMap.size === 0) {
          this.subscriptions.delete(topic);
        }
      }
    };
  }

  subscriberCount(topic?: string): number {
    if (topic) {
      return this.subscriptions.get(topic)?.size ?? 0;
    }
    let total = 0;
    for (const map of this.subscriptions.values()) {
      total += map.size;
    }
    return total;
  }

  clear(): void {
    this.subscriptions.clear();
  }
}
