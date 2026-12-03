/**
 * Runtime regression tests for the contract/schema conformance fixes:
 * - contract-required fields are never filled in by schema defaults;
 * - timestamps are positive integers and are produced as branded `Timestamp` values;
 * - read-only contract collections are produced as frozen arrays.
 *
 * The compile-time half of the conformance strategy lives in
 * shared/src/schemas/conformance.ts and is verified by `npm run build`.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  moduleMetadataSchema,
  moduleRegistrationSchema,
  eventEnvelopeSchema,
  componentHealthSchema,
  systemHealthReportSchema,
  agentSessionSummarySchema,
  agentApprovalSummarySchema,
  agentStreamEventEnvelopeSchema,
  asModuleId,
  asSemVer,
  type AgentApprovalSummary,
  type AgentSessionSummary,
  type AgentStreamEventEnvelope,
  type ComponentHealth,
  type EventEnvelope,
  type ModuleMetadata,
  type ModuleRegistration,
  type SystemHealthReport,
  type Timestamp,
} from '../shared/dist/index.js';

const VALID_TIMESTAMP = 1733196000000;
const INVALID_TIMESTAMPS = [0, -1, 1.5];

const moduleMetadata = {
  id: asModuleId('test.module'),
  name: '@clue/test',
  version: asSemVer('1.0.0'),
  kind: 'backend',
  description: 'Test module',
  capabilities: [{ name: 'testing', version: '1.0.0' }],
  dependencies: ['@clue/shared'],
};

const eventEnvelope = {
  id: '123e4567-e89b-12d3-a456-426614174000',
  topic: 'system.event',
  source: 'test',
  timestamp: VALID_TIMESTAMP,
  priority: 'normal',
  payload: { status: 'ready' },
};

const agentSessionSummary = {
  sessionId: 'clue-sess-001',
  status: 'idle',
  createdAt: VALID_TIMESTAMP,
  updatedAt: VALID_TIMESTAMP,
};

const agentApprovalSummary = {
  approvalId: '123e4567-e89b-12d3-a456-426614174000',
  sessionId: 'clue-sess-001',
  turnId: 'clue-turn-001',
  itemId: 'item-1',
  kind: 'command_execution',
  summary: 'Run a command',
  allowedDecisions: ['accept', 'decline'],
  createdAt: VALID_TIMESTAMP,
};

const agentStreamEventEnvelope = {
  id: '123e4567-e89b-12d3-a456-426614174000',
  sessionId: 'clue-sess-001',
  timestamp: VALID_TIMESTAMP,
  payload: {
    sessionId: 'clue-sess-001',
    eventType: 'turn.started',
  },
};

interface TimestampCase {
  readonly name: string;
  readonly schema: { safeParse(value: unknown): { success: boolean } };
  readonly build: (timestamp: number) => Record<string, unknown>;
}

const timestampCases: ReadonlyArray<TimestampCase> = [
  {
    name: 'eventEnvelope.timestamp',
    schema: eventEnvelopeSchema,
    build: (timestamp) => ({ ...eventEnvelope, timestamp }),
  },
  {
    name: 'moduleRegistration.registeredAt',
    schema: moduleRegistrationSchema,
    build: (registeredAt) => ({ metadata: moduleMetadata, registeredAt, status: 'registered' }),
  },
  {
    name: 'componentHealth.timestamp',
    schema: componentHealthSchema,
    build: (timestamp) => ({ name: 'backend.core', status: 'healthy', timestamp }),
  },
  {
    name: 'systemHealthReport.timestamp',
    schema: systemHealthReportSchema,
    build: (timestamp) => ({ status: 'healthy', timestamp, uptimeSeconds: 0, components: {} }),
  },
  {
    name: 'agentSessionSummary.createdAt',
    schema: agentSessionSummarySchema,
    build: (createdAt) => ({ ...agentSessionSummary, createdAt }),
  },
  {
    name: 'agentSessionSummary.updatedAt',
    schema: agentSessionSummarySchema,
    build: (updatedAt) => ({ ...agentSessionSummary, updatedAt }),
  },
  {
    name: 'agentApprovalSummary.createdAt',
    schema: agentApprovalSummarySchema,
    build: (createdAt) => ({ ...agentApprovalSummary, createdAt }),
  },
  {
    name: 'agentApprovalSummary.expiresAt',
    schema: agentApprovalSummarySchema,
    build: (expiresAt) => ({ ...agentApprovalSummary, expiresAt }),
  },
  {
    name: 'agentStreamEventEnvelope.timestamp',
    schema: agentStreamEventEnvelopeSchema,
    build: (timestamp) => ({ ...agentStreamEventEnvelope, timestamp }),
  },
];

describe('Contract and schema conformance', () => {
  it('requires the fields the contracts declare as required (no schema defaults)', () => {
    const missingCapabilities: Record<string, unknown> = { ...moduleMetadata };
    delete missingCapabilities['capabilities'];
    const missingDependencies: Record<string, unknown> = { ...moduleMetadata };
    delete missingDependencies['dependencies'];

    for (const [field, value] of [
      ['capabilities', missingCapabilities],
      ['dependencies', missingDependencies],
    ] as const) {
      const result = moduleMetadataSchema.safeParse(value);
      assert.equal(result.success, false, `module metadata without ${field} must be rejected`);
      if (!result.success) {
        assert.ok(
          result.error.issues.some((issue) => issue.path[0] === field),
          `the rejection must name ${field}`
        );
      }
    }

    const missingPriority: Record<string, unknown> = { ...eventEnvelope };
    delete missingPriority['priority'];
    const priorityResult = eventEnvelopeSchema.safeParse(missingPriority);
    assert.equal(priorityResult.success, false, 'an event without priority must be rejected');
    if (!priorityResult.success) {
      assert.ok(priorityResult.error.issues.some((issue) => issue.path[0] === 'priority'));
    }

    const missingPayload: Record<string, unknown> = { ...eventEnvelope };
    delete missingPayload['payload'];
    const payloadResult = eventEnvelopeSchema.safeParse(missingPayload);
    assert.equal(payloadResult.success, false, 'an event without payload must be rejected');
    if (!payloadResult.success) {
      assert.equal(payloadResult.error.issues[0]?.message, 'Event payload is required');
    }

    // An explicitly present payload, including `undefined`, is still a payload.
    assert.equal(eventEnvelopeSchema.safeParse({ ...eventEnvelope, payload: undefined }).success, true);
  });

  it('accepts only positive integer timestamps and produces branded Timestamp values', () => {
    for (const testCase of timestampCases) {
      const valid = testCase.schema.safeParse(testCase.build(VALID_TIMESTAMP));
      assert.equal(valid.success, true, `${testCase.name} must accept a valid timestamp`);

      for (const invalid of INVALID_TIMESTAMPS) {
        assert.equal(
          testCase.schema.safeParse(testCase.build(invalid)).success,
          false,
          `${testCase.name} must reject ${invalid}`
        );
      }
    }

    const parsed = eventEnvelopeSchema.safeParse(eventEnvelope);
    assert.ok(parsed.success);
    const timestamp: Timestamp = parsed.data.timestamp;
    assert.equal(timestamp, VALID_TIMESTAMP);
  });

  it('produces contract-typed values with read-only collections', () => {
    const metadataResult = moduleMetadataSchema.safeParse(moduleMetadata);
    assert.ok(metadataResult.success);
    const metadata: ModuleMetadata = metadataResult.data;
    assert.equal(Object.isFrozen(metadata.capabilities), true);
    assert.equal(Object.isFrozen(metadata.dependencies), true);
    assert.equal(metadata.id, 'test.module');
    assert.equal(metadata.version, '1.0.0');

    const registrationResult = moduleRegistrationSchema.safeParse({
      metadata: moduleMetadata,
      registeredAt: VALID_TIMESTAMP,
      status: 'active',
    });
    assert.ok(registrationResult.success);
    const registration: ModuleRegistration = registrationResult.data;
    assert.equal(registration.status, 'active');

    const envelopeResult = eventEnvelopeSchema.safeParse(eventEnvelope);
    assert.ok(envelopeResult.success);
    // Zod types the `z.unknown()` payload as optional; its presence is enforced at runtime.
    const envelope: EventEnvelope<unknown> = {
      ...envelopeResult.data,
      payload: envelopeResult.data.payload,
    };
    assert.equal(envelope.id, eventEnvelope.id);

    const componentResult = componentHealthSchema.safeParse({
      name: 'backend.core',
      status: 'healthy',
      timestamp: VALID_TIMESTAMP,
    });
    assert.ok(componentResult.success);
    const component: ComponentHealth = componentResult.data;

    const reportResult = systemHealthReportSchema.safeParse({
      status: 'healthy',
      timestamp: VALID_TIMESTAMP,
      uptimeSeconds: 1,
      components: { backend: component },
    });
    assert.ok(reportResult.success);
    const report: SystemHealthReport = reportResult.data;
    assert.equal(report.components['backend']?.name, 'backend.core');

    const summaryResult = agentSessionSummarySchema.safeParse(agentSessionSummary);
    assert.ok(summaryResult.success);
    const summary: AgentSessionSummary = summaryResult.data;
    assert.equal(summary.sessionId, 'clue-sess-001');

    const approvalResult = agentApprovalSummarySchema.safeParse(agentApprovalSummary);
    assert.ok(approvalResult.success);
    const approval: AgentApprovalSummary = approvalResult.data;
    assert.equal(Object.isFrozen(approval.allowedDecisions), true);

    const streamResult = agentStreamEventEnvelopeSchema.safeParse(agentStreamEventEnvelope);
    assert.ok(streamResult.success);
    const streamEvent: AgentStreamEventEnvelope = streamResult.data;
    assert.equal(streamEvent.payload.eventType, 'turn.started');
  });
});
