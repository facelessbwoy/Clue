/**
 * Platform-neutral agent orchestration, streaming, approval, and provider/model reference contracts.
 *
 * BOUNDARY RULE:
 * These contracts belong to @clue/shared and are consumed by both @clue/frontend and @clue/backend.
 * They MUST NOT contain Codex wire types, JSON-RPC correlation fields, raw codexThreadId /
 * codexSessionId / codexTurnId identifiers, CODEX_HOME paths, credentials, or internal paths.
 */

import type { CorrelationId, EntityId, Timestamp, UUID } from '../types/identifiers.js';

export type AgentSessionStatus =
  | 'created'
  | 'idle'
  | 'running'
  | 'awaiting_approval'
  | 'cancelling'
  | 'suspended'
  | 'archived'
  | 'failed';

export type AgentProviderCompatibilityTier =
  | 'directly_codex_compatible'
  | 'verified_gateway_compatible'
  | 'clue_connectable_only'
  | 'not_codex_usable';

export interface ProviderModelReference {
  readonly providerId: string;
  readonly modelId: string;
  readonly displayName?: string | undefined;
  readonly compatibilityTier: AgentProviderCompatibilityTier;
}

export interface AgentSessionSummary {
  readonly sessionId: EntityId;
  readonly title?: string | undefined;
  readonly status: AgentSessionStatus;
  readonly modelRef?: ProviderModelReference | undefined;
  readonly createdAt: Timestamp;
  readonly updatedAt: Timestamp;
}

export type ApprovalDecision =
  | 'accept'
  | 'accept_for_session'
  | 'decline'
  | 'cancel';

export type AgentApprovalKind =
  | 'command_execution'
  | 'file_change'
  | 'permissions'
  | 'user_input';

export interface AgentApprovalSummary {
  readonly approvalId: UUID;
  readonly sessionId: EntityId;
  readonly turnId: EntityId;
  readonly itemId: string;
  readonly kind: AgentApprovalKind;
  readonly summary: string;
  readonly command?: string | undefined;
  readonly filePaths?: ReadonlyArray<string> | undefined;
  readonly allowedDecisions: ReadonlyArray<ApprovalDecision>;
  readonly expiresAt?: Timestamp | undefined;
  readonly createdAt: Timestamp;
}

export interface SubmitApprovalDecisionRequest {
  readonly sessionId: EntityId;
  readonly approvalId: UUID;
  readonly decision: ApprovalDecision;
  readonly reason?: string | undefined;
}

export interface SubmitTurnRequest {
  readonly sessionId: EntityId;
  readonly prompt: string;
  readonly modelRef?: ProviderModelReference | undefined;
  readonly correlationId?: CorrelationId | undefined;
}

export interface InterruptTurnRequest {
  readonly sessionId: EntityId;
  readonly turnId: EntityId;
  readonly reason?: string | undefined;
}

export type NormalizedAgentItemKind =
  | 'user_message'
  | 'agent_message'
  | 'reasoning'
  | 'plan'
  | 'command_execution'
  | 'file_change'
  | 'mcp_tool_call'
  | 'web_search'
  | 'image_generation'
  | 'collab_agent_tool_call'
  | 'context_compaction'
  | 'other';

export type AgentItemLifecycleStatus =
  | 'in_progress'
  | 'completed'
  | 'declined'
  | 'failed';

export interface NormalizedAgentItemSummary {
  readonly itemId: string;
  readonly kind: NormalizedAgentItemKind;
  readonly status: AgentItemLifecycleStatus;
  readonly summary?: string | undefined;
  readonly startedAt?: Timestamp | undefined;
  readonly completedAt?: Timestamp | undefined;
}

export type AgentStreamEventType =
  | 'session.state_changed'
  | 'turn.started'
  | 'turn.completed'
  | 'item.started'
  | 'item.delta'
  | 'item.completed'
  | 'approval.requested'
  | 'approval.resolved'
  | 'error';

export interface AgentStreamEventPayload {
  readonly sessionId: EntityId;
  readonly turnId?: EntityId | undefined;
  readonly itemId?: string | undefined;
  readonly itemKind?: NormalizedAgentItemKind | undefined;
  readonly eventType: AgentStreamEventType;
  readonly deltaText?: string | undefined;
  readonly item?: NormalizedAgentItemSummary | undefined;
  readonly approval?: AgentApprovalSummary | undefined;
  readonly data?: Record<string, unknown> | undefined;
}

export interface AgentStreamEventEnvelope {
  readonly id: UUID;
  readonly sessionId: EntityId;
  readonly sequence?: number | undefined;
  readonly timestamp: Timestamp;
  readonly correlationId?: CorrelationId | undefined;
  readonly payload: AgentStreamEventPayload;
}
