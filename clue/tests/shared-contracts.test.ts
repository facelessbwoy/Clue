/**
 * Tests for Shared Contracts, Schemas, and Standardized Error Serialization.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  moduleMetadataSchema,
  eventEnvelopeSchema,
  systemHealthReportSchema,
  LIFECYCLE_STATES,
  LIFECYCLE_TRANSITIONS,
  isValidLifecycleTransition,
  ClueError,
  ErrorCode,
  asModuleId,
  asSemVer,
  type LifecycleState,
} from '../shared/dist/index.js';

describe('Shared Schemas & Contracts', () => {
  describe('Module Metadata Validation', () => {
    it('accepts valid module metadata', () => {
      const valid = {
        id: asModuleId('test.module'),
        name: '@clue/test',
        version: asSemVer('1.2.3'),
        kind: 'backend',
        description: 'Test backend module',
        capabilities: [
          { name: 'testing', version: '1.0.0', description: 'Test capability' },
        ],
        dependencies: ['@clue/shared'],
      };

      const result = moduleMetadataSchema.safeParse(valid);
      assert.equal(result.success, true);
      if (result.success) {
        assert.equal(result.data.name, '@clue/test');
        assert.equal(result.data.version, '1.2.3');
      }
    });

    it('rejects invalid semantic versioning format', () => {
      const invalid = {
        id: asModuleId('test.module'),
        name: '@clue/test',
        version: 'v1.2', // missing patch and invalid prefix
        kind: 'backend',
        description: 'Invalid semver module',
      };

      const result = moduleMetadataSchema.safeParse(invalid);
      assert.equal(result.success, false);
      if (!result.success) {
        const hasSemverError = result.error.errors.some((e) =>
          e.message.includes('Semantic Version')
        );
        assert.equal(hasSemverError, true);
      }
    });

    it('rejects invalid module kind', () => {
      const invalid = {
        id: asModuleId('test.module'),
        name: '@clue/test',
        version: '1.0.0',
        kind: 'unsupported-kind',
        description: 'Invalid kind',
      };

      const result = moduleMetadataSchema.safeParse(invalid);
      assert.equal(result.success, false);
    });
  });

  describe('Event Envelope Validation', () => {
    it('accepts valid event envelope', () => {
      const validEvent = {
        id: '123e4567-e89b-12d3-a456-426614174000',
        topic: 'system.lifecycle.started',
        source: 'backend.core',
        timestamp: Date.now(),
        priority: 'high',
        correlationId: 'corr-98765',
        payload: { status: 'ready' },
      };

      const result = eventEnvelopeSchema.safeParse(validEvent);
      assert.equal(result.success, true);
      if (result.success) {
        assert.equal(result.data.priority, 'high');
        assert.equal(result.data.correlationId, 'corr-98765');
      }
    });

    it('rejects event with invalid UUID identifier', () => {
      const invalidEvent = {
        id: 'not-a-valid-uuid',
        topic: 'system.event',
        source: 'test',
        timestamp: Date.now(),
        priority: 'normal',
        payload: {},
      };

      const result = eventEnvelopeSchema.safeParse(invalidEvent);
      assert.equal(result.success, false);
      if (!result.success) {
        assert.equal(result.error.errors[0]?.message, 'Event id must be a valid UUID');
      }
    });

    it('rejects event with invalid priority level', () => {
      const invalidEvent = {
        id: '123e4567-e89b-12d3-a456-426614174000',
        topic: 'system.event',
        source: 'test',
        timestamp: Date.now(),
        priority: 'urgent', // not an allowed priority
        payload: {},
      };

      const result = eventEnvelopeSchema.safeParse(invalidEvent);
      assert.equal(result.success, false);
    });
  });

  describe('Health Report Schema Validation', () => {
    it('accepts valid system health report', () => {
      const validHealth = {
        status: 'healthy',
        timestamp: Date.now(),
        uptimeSeconds: 120,
        components: {
          backend: {
            name: 'backend.core',
            status: 'healthy',
            timestamp: Date.now(),
            latencyMs: 12,
          },
        },
      };

      const result = systemHealthReportSchema.safeParse(validHealth);
      assert.equal(result.success, true);
    });
  });

  describe('Lifecycle Contract', () => {
    it('exports one lifecycle vocabulary with a total, frozen transition table', () => {
      assert.deepEqual(
        [...LIFECYCLE_STATES],
        [
          'uninitialized',
          'initializing',
          'initialized',
          'starting',
          'running',
          'stopping',
          'stopped',
          'failed',
        ]
      );

      assert.deepEqual(Object.keys(LIFECYCLE_TRANSITIONS).sort(), [...LIFECYCLE_STATES].sort());
      assert.equal(Object.isFrozen(LIFECYCLE_TRANSITIONS), true);

      for (const from of LIFECYCLE_STATES) {
        const targets = LIFECYCLE_TRANSITIONS[from];
        assert.equal(Object.isFrozen(targets), true);
        for (const to of targets) {
          assert.ok(
            (LIFECYCLE_STATES as ReadonlyArray<string>).includes(to),
            `${from} -> ${to} must target a declared state`
          );
        }
      }

      assert.deepEqual([...LIFECYCLE_TRANSITIONS.stopped], [], 'stopped must be terminal');
      assert.deepEqual([...LIFECYCLE_TRANSITIONS.failed].sort(), ['stopped', 'stopping']);
    });

    it('exposes a transition predicate consistent with the table', () => {
      for (const from of LIFECYCLE_STATES) {
        for (const to of LIFECYCLE_STATES) {
          assert.equal(
            isValidLifecycleTransition(from, to),
            LIFECYCLE_TRANSITIONS[from].includes(to),
            `${from} -> ${to}`
          );
        }
      }
    });

    it('rejects a state outside the vocabulary at compile time', () => {
      // @ts-expect-error 'READY' is not part of the shared lifecycle vocabulary
      const invalid: LifecycleState = 'READY';
      assert.equal(invalid, 'READY');
    });
  });

  describe('Standardized Error Model & Serialization', () => {
    it('creates and serializes ClueError correctly', () => {
      const error = new ClueError({
        code: ErrorCode.VALIDATION_ERROR,
        category: 'validation',
        message: 'Input schema verification failed',
        correlationId: 'corr-1234',
        details: { field: 'version', expected: 'SemVer' },
        cause: new Error('Internal validation thrown'),
      });

      const serialized = error.toSerializable();

      // Verify required fields
      assert.equal(serialized.code, ErrorCode.VALIDATION_ERROR);
      assert.equal(serialized.category, 'validation');
      assert.equal(serialized.message, 'Input schema verification failed');
      assert.equal(serialized.correlationId, 'corr-1234');
      assert.deepEqual(serialized.details, { field: 'version', expected: 'SemVer' });
      assert.equal(typeof serialized.timestamp, 'number');

      // CRITICAL: Ensure internal stack trace is NOT exposed
      assert.equal('stack' in serialized, false);
      assert.equal('cause' in serialized, false);
    });

    it('supports static factory methods', () => {
      const contractErr = ClueError.contract('Invalid contract method invocation');
      assert.equal(contractErr.code, ErrorCode.CONTRACT_VIOLATION);
      assert.equal(contractErr.category, 'contract');

      const serialized = contractErr.toSerializable();
      assert.equal(serialized.code, ErrorCode.CONTRACT_VIOLATION);
      assert.equal('stack' in serialized, false);
    });
  });
});
