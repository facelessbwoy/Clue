/**
 * Unit tests for EventBus, subscriber isolation, and envelope validation.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  asTimestamp,
  asUUID,
  ClueError,
  ErrorCode,
  type EventEnvelope,
} from '@clue/shared';
import { EventBus } from '../core/events/index.js';

describe('EventBus Infrastructure', () => {
  it('delivers events to multiple subscribers', async () => {
    const bus = new EventBus();
    const received1: any[] = [];
    const received2: any[] = [];

    bus.subscribe('user.created', (event) => {
      received1.push(event.payload);
    });

    bus.subscribe('user.created', (event) => {
      received2.push(event.payload);
    });

    const event: EventEnvelope<{ username: string }> = {
      id: asUUID('123e4567-e89b-12d3-a456-426614174000'),
      topic: 'user.created',
      source: 'auth-service',
      timestamp: asTimestamp(Date.now()),
      priority: 'normal',
      payload: { username: 'alice' },
    };

    await bus.publish(event);

    assert.equal(received1.length, 1);
    assert.equal(received2.length, 1);
    assert.deepEqual(received1[0], { username: 'alice' });
    assert.deepEqual(received2[0], { username: 'alice' });
  });

  it('delivers events to wildcard subscribers', async () => {
    const bus = new EventBus();
    const wildEvents: string[] = [];

    bus.subscribe('*', (e) => {
      wildEvents.push(e.topic);
    });

    const makeEvent = (topic: string): EventEnvelope => ({
      id: asUUID('123e4567-e89b-12d3-a456-426614174000'),
      topic,
      source: 'test',
      timestamp: asTimestamp(Date.now()),
      priority: 'low',
      payload: {},
    });

    await bus.publish(makeEvent('topic.a'));
    await bus.publish(makeEvent('topic.b'));

    assert.deepEqual(wildEvents, ['topic.a', 'topic.b']);
  });

  it('validates event envelope and rejects invalid event format', async () => {
    const bus = new EventBus();

    const invalidEvent: any = {
      id: 'not-a-uuid',
      topic: '', // empty topic
      source: 'test',
      timestamp: -1, // invalid timestamp
      payload: null,
    };

    await assert.rejects(
      async () => bus.publish(invalidEvent),
      (err: unknown) =>
        err instanceof ClueError && (err as ClueError).code === ErrorCode.VALIDATION_ERROR
    );
  });

  it('unsubscribes handler cleanly', async () => {
    const bus = new EventBus();
    let count = 0;

    const unsubscribe = bus.subscribe('counter.tick', () => {
      count++;
    });

    const event: EventEnvelope = {
      id: asUUID('123e4567-e89b-12d3-a456-426614174000'),
      topic: 'counter.tick',
      source: 'test',
      timestamp: asTimestamp(Date.now()),
      priority: 'normal',
      payload: {},
    };

    await bus.publish(event);
    assert.equal(count, 1);

    unsubscribe();
    await bus.publish(event);
    assert.equal(count, 1); // Not incremented after unsubscribe
  });

  it('isolates subscriber errors so failing handler does not block other handlers', async () => {
    const bus = new EventBus();
    let handler2Ran = false;

    bus.subscribe('fault.test', () => {
      throw new Error('Fatal failure in subscriber 1');
    });

    bus.subscribe('fault.test', () => {
      handler2Ran = true;
    });

    const event: EventEnvelope = {
      id: asUUID('123e4567-e89b-12d3-a456-426614174000'),
      topic: 'fault.test',
      source: 'test',
      timestamp: asTimestamp(Date.now()),
      priority: 'normal',
      payload: {},
    };

    // publish should complete without throwing to caller
    await bus.publish(event);

    assert.equal(handler2Ran, true);
  });
});
