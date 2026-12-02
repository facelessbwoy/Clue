/**
 * Public Backend API & Phase 4 Codex Integration Boundary.
 *
 * ARCHITECTURAL INVARIANT:
 * OpenAI Codex is CLUE's exclusive agent orchestration engine.
 * Codex owns the reasoning, planning, and execution coordination loop.
 * CLUE provides the host container, security enforcement, module management,
 * persistence, and event delivery infrastructure.
 *
 * Alternative reasoning engines, fallback planners, and homemade LLM loops
 * are strictly prohibited by this architectural boundary.
 */

import type { UUID, CorrelationId, Timestamp } from '@clue/shared';

export type AgentSessionState =
  | 'idle'
  | 'planning'
  | 'executing'
  | 'awaiting_approval'
  | 'completed'
  | 'cancelled'
  | 'failed';

export interface AgentExecutionRequest {
  readonly sessionId: string;
  readonly prompt: string;
  readonly context?: Record<string, unknown> | undefined;
  readonly correlationId?: CorrelationId | undefined;
}

export interface AgentExecutionEvent<T = unknown> {
  readonly id: UUID;
  readonly sessionId: string;
  readonly type: 'plan_created' | 'tool_call_requested' | 'tool_call_completed' | 'output_chunk' | 'state_changed' | 'error';
  readonly timestamp: Timestamp;
  readonly payload: T;
}

export interface ToolApprovalRequest {
  readonly approvalId: string;
  readonly sessionId: string;
  readonly toolName: string;
  readonly parameters: Record<string, unknown>;
  readonly riskLevel: 'low' | 'medium' | 'high';
}

/**
 * Dedicated contract for the Phase 4 Codex Agent Subsystem.
 * The implementation will be integrated as a first-class module in Phase 4.
 */
export interface CodexAgentContract {
  readonly engineName: 'openai-codex';
  createSession(metadata?: Record<string, unknown>): Promise<{ sessionId: string }>;
  execute(request: AgentExecutionRequest): Promise<AsyncIterable<AgentExecutionEvent>>;
  cancelSession(sessionId: string, reason?: string): Promise<void>;
  submitToolApproval(approvalId: string, approved: boolean): Promise<void>;
  getSessionState(sessionId: string): Promise<AgentSessionState>;
}
