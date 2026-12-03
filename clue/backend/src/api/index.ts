/**
 * Reconciled Backend Orchestration Port & Security Boundary (Phase 5 Step 1).
 *
 * ARCHITECTURAL INVARIANT:
 * OpenAI Codex (`codex app-server`, pinned v0.173.0) is CLUE's exclusive agent
 * orchestration engine. Codex owns reasoning, planning, and execution loops.
 * CLUE owns user identity, workspace ACLs, policy enforcement, persistence,
 * process isolation, and streaming delivery via @clue/shared contracts.
 *
 * Alternative reasoning engines, fallback planners, and homemade LLM loops
 * are strictly prohibited by this boundary.
 */

import type {
  AgentSessionSummary,
  AgentStreamEventEnvelope,
  ApprovalDecision,
  CorrelationId,
  EntityId,
  ProviderModelReference,
  UUID,
} from '@clue/shared';

// Codex wire contracts and provider compatibility descriptors remain backend-internal.
// Import them directly from their modules; do not expose them through @clue/backend.

/** Authenticated backend execution principal (never sourced blindly from client claims) */
export interface ExecutionPrincipal {
  readonly userId: EntityId;
  readonly roles: ReadonlyArray<string>;
}

/** Backend-computed Codex sandbox mode enforced per session/turn */
export type BackendSandboxPolicy = 'read-only' | 'workspace-write';

/** Backend-computed Codex approval policy enforced per session/turn */
export type BackendApprovalPolicy = 'untrusted' | 'on-request';

export interface CreateAgentSessionInput {
  readonly principal: ExecutionPrincipal;
  readonly workspaceRoot: string;
  readonly title?: string | undefined;
  readonly modelRef?: ProviderModelReference | undefined;
}

export interface ForkAgentSessionInput {
  readonly principal: ExecutionPrincipal;
  readonly sourceSessionId: EntityId;
  readonly workspaceRoot?: string | undefined;
  readonly title?: string | undefined;
}

export interface BackendSubmitTurnInput {
  readonly principal: ExecutionPrincipal;
  readonly sessionId: EntityId;
  readonly prompt: string;
  readonly sandboxPolicy: BackendSandboxPolicy;
  readonly approvalPolicy: BackendApprovalPolicy;
  readonly modelRef?: ProviderModelReference | undefined;
  readonly correlationId?: CorrelationId | undefined;
}

export interface BackendInterruptTurnInput {
  readonly principal: ExecutionPrincipal;
  readonly sessionId: EntityId;
  readonly turnId: EntityId;
  readonly reason?: string | undefined;
}

export interface BackendSubmitApprovalInput {
  readonly principal: ExecutionPrincipal;
  readonly sessionId: EntityId;
  readonly approvalId: UUID;
  readonly decision: ApprovalDecision;
  readonly reason?: string | undefined;
}

/**
 * Reconciled public orchestration port implemented by the Phase 7 Codex runtime module.
 * Replaces the pre-verification Phase 4 draft contract.
 */
export interface CodexOrchestratorPort {
  readonly engineName: 'openai-codex';
  createSession(input: CreateAgentSessionInput): Promise<AgentSessionSummary>;
  forkSession(input: ForkAgentSessionInput): Promise<AgentSessionSummary>;
  getSession(principal: ExecutionPrincipal, sessionId: EntityId): Promise<AgentSessionSummary>;
  archiveSession(principal: ExecutionPrincipal, sessionId: EntityId): Promise<void>;
  submitTurn(input: BackendSubmitTurnInput): Promise<{ turnId: EntityId }>;
  interruptTurn(input: BackendInterruptTurnInput): Promise<void>;
  submitApproval(input: BackendSubmitApprovalInput): Promise<void>;
  subscribeSessionEvents(
    principal: ExecutionPrincipal,
    sessionId: EntityId,
    handler: (event: AgentStreamEventEnvelope) => void
  ): Promise<() => void>;
}
