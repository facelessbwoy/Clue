/**
 * Compile-time conformance between the hand-written contracts and their Zod schemas.
 *
 * `SharedSchemaConformance` fails to compile when a schema and the contract it
 * validates drift apart. This module is internal to @clue/shared and is
 * intentionally not re-exported from the package entry point.
 *
 * The check has two parts:
 * 1. The schema output type and the contract are mutually assignable, so a parsed
 *    value is exactly the contract (brands, required fields, read-only collections).
 * 2. The schema accepts no sparser input than it produces, so a `.default(...)` on a
 *    contract field is reported instead of silently filling in a required value.
 */

import type { z } from 'zod';
import type {
  AgentApprovalKind,
  AgentApprovalSummary,
  AgentItemLifecycleStatus,
  AgentProviderCompatibilityTier,
  AgentSessionStatus,
  AgentSessionSummary,
  AgentStreamEventEnvelope,
  AgentStreamEventPayload,
  AgentStreamEventType,
  ApprovalDecision,
  ComponentHealth,
  EventEnvelope,
  EventPriority,
  HealthStatus,
  InterruptTurnRequest,
  ModuleCapability,
  ModuleKind,
  ModuleMetadata,
  ModuleRegistration,
  ModuleRegistrationStatus,
  NormalizedAgentItemKind,
  NormalizedAgentItemSummary,
  ProviderModelReference,
  SubmitApprovalDecisionRequest,
  SubmitTurnRequest,
  SystemHealthReport,
} from '../contracts/index.js';
import {
  agentApprovalKindSchema,
  agentApprovalSummarySchema,
  agentItemLifecycleStatusSchema,
  agentProviderCompatibilityTierSchema,
  agentSessionStatusSchema,
  agentSessionSummarySchema,
  agentStreamEventEnvelopeSchema,
  agentStreamEventPayloadSchema,
  agentStreamEventTypeSchema,
  approvalDecisionSchema,
  interruptTurnRequestSchema,
  normalizedAgentItemKindSchema,
  normalizedAgentItemSummarySchema,
  providerModelReferenceSchema,
  submitApprovalDecisionRequestSchema,
  submitTurnRequestSchema,
} from './agent.schema.js';
import { eventEnvelopeSchema, eventPrioritySchema } from './event.schema.js';
import {
  componentHealthSchema,
  healthStatusSchema,
  systemHealthReportSchema,
} from './health.schema.js';
import {
  moduleCapabilitySchema,
  moduleKindSchema,
  moduleMetadataSchema,
  moduleRegistrationSchema,
  moduleRegistrationStatusSchema,
} from './module.schema.js';

/** Keys of `T` that may be absent. */
type OptionalKeys<T> = T extends object
  ? { [K in keyof T]-?: {} extends Pick<T, K> ? K : never }[keyof T]
  : never;

type ConformanceFailure<Reason extends string, SchemaSide, Contract> = {
  readonly schemaConformanceFailure: Reason;
  readonly schema: SchemaSide;
  readonly contract: Contract;
};

/**
 * Resolves to `true` when `Schema` and `Contract` describe the same value.
 *
 * `RelaxedKeys` lists contract keys excluded from the assignability comparison.
 * It exists for `z.unknown()` fields, which Zod types as optional on both sides
 * of a parse; their presence is enforced by the schema at runtime instead.
 */
export type SchemaMatchesContract<
  Schema extends z.ZodTypeAny,
  Contract,
  RelaxedKeys extends keyof Contract & keyof z.output<Schema> = never,
> =
  Omit<z.output<Schema>, RelaxedKeys> extends Omit<Contract, RelaxedKeys>
    ? Omit<Contract, RelaxedKeys> extends Omit<z.output<Schema>, RelaxedKeys>
      ? [OptionalKeys<z.input<Schema>>] extends [OptionalKeys<z.output<Schema>>]
        ? [OptionalKeys<z.output<Schema>>] extends [OptionalKeys<z.input<Schema>>]
          ? true
          : ConformanceFailure<
              'schema output has optional keys that the schema input treats as required',
              z.output<Schema>,
              Contract
            >
        : ConformanceFailure<
            'schema input has optional keys (defaults) that are required in the schema output',
            z.input<Schema>,
            Contract
          >
      : ConformanceFailure<
          'contract is not assignable to the schema output type',
          z.output<Schema>,
          Contract
        >
    : ConformanceFailure<
        'schema output type is not assignable to the contract',
        z.output<Schema>,
        Contract
      >;

/** Fails to compile unless every entry of `T` resolved to `true`. */
type AssertAllConforming<T extends Record<keyof T, true>> = T;

/**
 * Every contract schema paired with the contract it validates.
 * Add one entry whenever a contract and its schema are added.
 */
type ConformanceTable = {
  // module.ts
  readonly moduleKind: SchemaMatchesContract<typeof moduleKindSchema, ModuleKind>;
  readonly moduleCapability: SchemaMatchesContract<
    typeof moduleCapabilitySchema,
    ModuleCapability
  >;
  readonly moduleMetadata: SchemaMatchesContract<typeof moduleMetadataSchema, ModuleMetadata>;
  readonly moduleRegistrationStatus: SchemaMatchesContract<
    typeof moduleRegistrationStatusSchema,
    ModuleRegistrationStatus
  >;
  readonly moduleRegistration: SchemaMatchesContract<
    typeof moduleRegistrationSchema,
    ModuleRegistration
  >;
  // event.ts
  readonly eventPriority: SchemaMatchesContract<typeof eventPrioritySchema, EventPriority>;
  // Zod types the `z.unknown()` payload as optional; eventEnvelopeSchema enforces its presence at runtime.
  readonly eventEnvelope: SchemaMatchesContract<
    typeof eventEnvelopeSchema,
    EventEnvelope<unknown>,
    'payload'
  >;
  // health.ts
  readonly healthStatus: SchemaMatchesContract<typeof healthStatusSchema, HealthStatus>;
  readonly componentHealth: SchemaMatchesContract<
    typeof componentHealthSchema,
    ComponentHealth
  >;
  readonly systemHealthReport: SchemaMatchesContract<
    typeof systemHealthReportSchema,
    SystemHealthReport
  >;
  // agent.ts
  readonly agentSessionStatus: SchemaMatchesContract<
    typeof agentSessionStatusSchema,
    AgentSessionStatus
  >;
  readonly agentProviderCompatibilityTier: SchemaMatchesContract<
    typeof agentProviderCompatibilityTierSchema,
    AgentProviderCompatibilityTier
  >;
  readonly providerModelReference: SchemaMatchesContract<
    typeof providerModelReferenceSchema,
    ProviderModelReference
  >;
  readonly agentSessionSummary: SchemaMatchesContract<
    typeof agentSessionSummarySchema,
    AgentSessionSummary
  >;
  readonly approvalDecision: SchemaMatchesContract<
    typeof approvalDecisionSchema,
    ApprovalDecision
  >;
  readonly agentApprovalKind: SchemaMatchesContract<
    typeof agentApprovalKindSchema,
    AgentApprovalKind
  >;
  readonly agentApprovalSummary: SchemaMatchesContract<
    typeof agentApprovalSummarySchema,
    AgentApprovalSummary
  >;
  readonly submitApprovalDecisionRequest: SchemaMatchesContract<
    typeof submitApprovalDecisionRequestSchema,
    SubmitApprovalDecisionRequest
  >;
  readonly submitTurnRequest: SchemaMatchesContract<
    typeof submitTurnRequestSchema,
    SubmitTurnRequest
  >;
  readonly interruptTurnRequest: SchemaMatchesContract<
    typeof interruptTurnRequestSchema,
    InterruptTurnRequest
  >;
  readonly normalizedAgentItemKind: SchemaMatchesContract<
    typeof normalizedAgentItemKindSchema,
    NormalizedAgentItemKind
  >;
  readonly agentItemLifecycleStatus: SchemaMatchesContract<
    typeof agentItemLifecycleStatusSchema,
    AgentItemLifecycleStatus
  >;
  readonly normalizedAgentItemSummary: SchemaMatchesContract<
    typeof normalizedAgentItemSummarySchema,
    NormalizedAgentItemSummary
  >;
  readonly agentStreamEventType: SchemaMatchesContract<
    typeof agentStreamEventTypeSchema,
    AgentStreamEventType
  >;
  readonly agentStreamEventPayload: SchemaMatchesContract<
    typeof agentStreamEventPayloadSchema,
    AgentStreamEventPayload
  >;
  readonly agentStreamEventEnvelope: SchemaMatchesContract<
    typeof agentStreamEventEnvelopeSchema,
    AgentStreamEventEnvelope
  >;
};

export type SharedSchemaConformance = AssertAllConforming<ConformanceTable>;
