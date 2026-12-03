/**
 * Runtime Zod validation schemas for CLUE public agent contracts.
 *
 * Enforces strict boundaries so backend-only identifiers (codexThreadId, codexSessionId,
 * codexTurnId, codexHome), credentials, JSON-RPC metadata, and internal filesystem paths
 * are never accepted or serialized across public APIs.
 */

import { z } from 'zod';
import { asCorrelationId, asEntityId, asUUID } from '../types/identifiers.js';
import { timestampSchema } from './timestamp.schema.js';

const restrictedPublicContractKeyValues = [
  'codexThreadId',
  'codexSessionId',
  'codexTurnId',
  'codexHome',
  'apiKey',
  'openaiApiKey',
  'codexApiKey',
  'bearerToken',
  'clueMcpToken',
  'authToken',
  'accessToken',
  'workspaceRoot',
  'jsonRpcId',
  'rpcProcessId',
  'pid',
  'processId',
  'credentialFile',
  'authJson',
] as const;

// Expose a frozen read-only list. Runtime validation uses a private Set so
// consumers cannot weaken the public boundary through Set.clear() or delete().
export const RESTRICTED_PUBLIC_CONTRACT_KEYS: readonly string[] = Object.freeze([
  ...restrictedPublicContractKeyValues,
]);
const restrictedPublicContractKeySet: ReadonlySet<string> = new Set(
  restrictedPublicContractKeyValues
);

function findRestrictedKeys(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object') {
    return [];
  }

  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => findRestrictedKeys(entry, `${prefix}[${index}]`));
  }

  const hits: string[] = [];
  for (const [key, nested] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (restrictedPublicContractKeySet.has(key)) {
      hits.push(path);
    }
    hits.push(...findRestrictedKeys(nested, path));
  }
  return hits;
}

export const agentSessionStatusSchema = z.enum([
  'created',
  'idle',
  'running',
  'awaiting_approval',
  'cancelling',
  'suspended',
  'archived',
  'failed',
]);

export const agentProviderCompatibilityTierSchema = z.enum([
  'directly_codex_compatible',
  'verified_gateway_compatible',
  'clue_connectable_only',
  'not_codex_usable',
]);

export const providerModelReferenceSchema = z
  .object({
    providerId: z.string().min(1, 'Provider ID must not be empty'),
    modelId: z.string().min(1, 'Model ID must not be empty'),
    displayName: z.string().min(1).optional(),
    compatibilityTier: agentProviderCompatibilityTierSchema,
  })
  .strict();

export const agentSessionSummarySchema = z
  .object({
    sessionId: z.string().min(1, 'Session ID must not be empty').transform(asEntityId),
    title: z.string().min(1).optional(),
    status: agentSessionStatusSchema,
    modelRef: providerModelReferenceSchema.optional(),
    createdAt: timestampSchema('createdAt must be a positive timestamp'),
    updatedAt: timestampSchema('updatedAt must be a positive timestamp'),
  })
  .strict();

export const approvalDecisionSchema = z.enum([
  'accept',
  'accept_for_session',
  'decline',
  'cancel',
]);

export const agentApprovalKindSchema = z.enum([
  'command_execution',
  'file_change',
  'permissions',
  'user_input',
]);

export const agentApprovalSummarySchema = z
  .object({
    approvalId: z.string().uuid('approvalId must be a valid UUID').transform(asUUID),
    sessionId: z.string().min(1, 'sessionId must not be empty').transform(asEntityId),
    turnId: z.string().min(1, 'turnId must not be empty').transform(asEntityId),
    itemId: z.string().min(1, 'itemId must not be empty'),
    kind: agentApprovalKindSchema,
    summary: z.string().min(1, 'summary must not be empty'),
    command: z.string().min(1).optional(),
    filePaths: z.array(z.string().min(1)).readonly().optional(),
    allowedDecisions: z
      .array(approvalDecisionSchema)
      .min(1, 'At least one allowed decision must be specified')
      .readonly(),
    expiresAt: timestampSchema('expiresAt must be a positive timestamp').optional(),
    createdAt: timestampSchema('createdAt must be a positive timestamp'),
  })
  .strict();

export const submitApprovalDecisionRequestSchema = z
  .object({
    sessionId: z.string().min(1, 'sessionId must not be empty').transform(asEntityId),
    approvalId: z.string().uuid('approvalId must be a valid UUID').transform(asUUID),
    decision: approvalDecisionSchema,
    reason: z.string().min(1).optional(),
  })
  .strict();

export const submitTurnRequestSchema = z
  .object({
    sessionId: z.string().min(1, 'sessionId must not be empty').transform(asEntityId),
    prompt: z.string().trim().min(1, 'prompt must not be empty'),
    modelRef: providerModelReferenceSchema.optional(),
    correlationId: z.string().min(1).transform(asCorrelationId).optional(),
  })
  .strict();

export const interruptTurnRequestSchema = z
  .object({
    sessionId: z.string().min(1, 'sessionId must not be empty').transform(asEntityId),
    turnId: z.string().min(1, 'turnId must not be empty').transform(asEntityId),
    reason: z.string().min(1).optional(),
  })
  .strict();

export const normalizedAgentItemKindSchema = z.enum([
  'user_message',
  'agent_message',
  'reasoning',
  'plan',
  'command_execution',
  'file_change',
  'mcp_tool_call',
  'web_search',
  'image_generation',
  'collab_agent_tool_call',
  'context_compaction',
  'other',
]);

export const agentItemLifecycleStatusSchema = z.enum([
  'in_progress',
  'completed',
  'declined',
  'failed',
]);

export const normalizedAgentItemSummarySchema = z
  .object({
    itemId: z.string().min(1, 'itemId must not be empty'),
    kind: normalizedAgentItemKindSchema,
    status: agentItemLifecycleStatusSchema,
    summary: z.string().min(1).optional(),
    startedAt: timestampSchema('startedAt must be a positive timestamp').optional(),
    completedAt: timestampSchema('completedAt must be a positive timestamp').optional(),
  })
  .strict();

export const agentStreamEventTypeSchema = z.enum([
  'session.state_changed',
  'turn.started',
  'turn.completed',
  'item.started',
  'item.delta',
  'item.completed',
  'approval.requested',
  'approval.resolved',
  'error',
]);

export const agentStreamEventPayloadSchema = z
  .object({
    sessionId: z.string().min(1, 'sessionId must not be empty').transform(asEntityId),
    turnId: z.string().min(1).transform(asEntityId).optional(),
    itemId: z.string().min(1).optional(),
    itemKind: normalizedAgentItemKindSchema.optional(),
    eventType: agentStreamEventTypeSchema,
    deltaText: z.string().optional(),
    item: normalizedAgentItemSummarySchema.optional(),
    approval: agentApprovalSummarySchema.optional(),
    data: z.record(z.unknown()).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.data !== undefined) {
      const restricted = findRestrictedKeys(val.data, 'data');
      for (const path of restricted) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [path],
          message: `Restricted backend/secret field "${path}" must not appear in public stream payloads`,
        });
      }
    }
  });

export const agentStreamEventEnvelopeSchema = z
  .object({
    id: z.string().uuid('Event id must be a valid UUID').transform(asUUID),
    sessionId: z.string().min(1, 'sessionId must not be empty').transform(asEntityId),
    sequence: z.number().int().nonnegative().optional(),
    timestamp: timestampSchema('timestamp must be a positive integer'),
    correlationId: z.string().min(1).transform(asCorrelationId).optional(),
    payload: agentStreamEventPayloadSchema,
  })
  .strict();

export type AgentSessionStatusSchema = z.infer<typeof agentSessionStatusSchema>;
export type AgentProviderCompatibilityTierSchema = z.infer<typeof agentProviderCompatibilityTierSchema>;
export type ProviderModelReferenceSchema = z.infer<typeof providerModelReferenceSchema>;
export type AgentSessionSummarySchema = z.infer<typeof agentSessionSummarySchema>;
export type ApprovalDecisionSchema = z.infer<typeof approvalDecisionSchema>;
export type AgentApprovalKindSchema = z.infer<typeof agentApprovalKindSchema>;
export type AgentApprovalSummarySchema = z.infer<typeof agentApprovalSummarySchema>;
export type SubmitApprovalDecisionRequestSchema = z.infer<typeof submitApprovalDecisionRequestSchema>;
export type SubmitTurnRequestSchema = z.infer<typeof submitTurnRequestSchema>;
export type InterruptTurnRequestSchema = z.infer<typeof interruptTurnRequestSchema>;
export type NormalizedAgentItemKindSchema = z.infer<typeof normalizedAgentItemKindSchema>;
export type AgentItemLifecycleStatusSchema = z.infer<typeof agentItemLifecycleStatusSchema>;
export type NormalizedAgentItemSummarySchema = z.infer<typeof normalizedAgentItemSummarySchema>;
export type AgentStreamEventTypeSchema = z.infer<typeof agentStreamEventTypeSchema>;
export type AgentStreamEventPayloadSchema = z.infer<typeof agentStreamEventPayloadSchema>;
export type AgentStreamEventEnvelopeSchema = z.infer<typeof agentStreamEventEnvelopeSchema>;
