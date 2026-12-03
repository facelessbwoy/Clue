/**
 * Backend-internal verified OpenAI Codex App Server protocol contracts (pinned to v0.173.0).
 *
 * SECURITY & BOUNDARY INVARIANT:
 * This module is strictly backend-internal. Nothing exported here (Codex thread/session/turn IDs,
 * JSON-RPC correlation IDs, CODEX_HOME paths, or process identifiers) may be re-exported
 * from @clue/shared or exposed to @clue/frontend.
 */

import { z } from 'zod';
import type {
  AgentApprovalKind,
  AgentSessionStatus,
  Brand,
  EntityId,
  Timestamp,
  UUID,
} from '@clue/shared';

export const PINNED_CODEX_CLI_VERSION = '0.173.0' as const;

/**
 * Distinct branded identifiers preventing accidental interchangeability across layers:
 * - EntityId (clueSessionId): CLUE durable application session ID (shared-safe)
 * - UUID (clueApprovalId): CLUE user-facing approval request UUID (shared-safe)
 * - CodexThreadId (thread.id): Codex conversation thread UUIDv7; changes on thread/fork
 * - CodexSessionId (thread.sessionId): Codex root session lineage ID across forked trees
 * - CodexTurnId (turn.id): Codex per-turn execution UUIDv7
 * - CodexItemId (item.id): Codex per-item identifier within a turn
 * - CodexApprovalCallbackId (params.approvalId): Optional Codex subcommand/stdin callback UUID
 */
export type CodexThreadId = Brand<string, 'CodexThreadId'>;
export type CodexSessionId = Brand<string, 'CodexSessionId'>;
export type CodexTurnId = Brand<string, 'CodexTurnId'>;
export type CodexItemId = Brand<string, 'CodexItemId'>;
export type CodexApprovalCallbackId = Brand<string, 'CodexApprovalCallbackId'>;
export type CodexProcessId = Brand<string, 'CodexProcessId'>;
export type JsonRpcCorrelationId = string | number;

export function asCodexThreadId(value: string): CodexThreadId {
  return value as CodexThreadId;
}

export function asCodexSessionId(value: string): CodexSessionId {
  return value as CodexSessionId;
}

export function asCodexTurnId(value: string): CodexTurnId {
  return value as CodexTurnId;
}

export function asCodexItemId(value: string): CodexItemId {
  return value as CodexItemId;
}

export function asCodexApprovalCallbackId(value: string): CodexApprovalCallbackId {
  return value as CodexApprovalCallbackId;
}

export function asCodexProcessId(value: string): CodexProcessId {
  return value as CodexProcessId;
}

/** Verified initialize.params.capabilities shape in Codex 0.173.0 */
export interface CodexHandshakeCapabilities {
  readonly experimentalApi: false;
  readonly requestAttestation: false;
  readonly optOutNotificationMethods?: ReadonlyArray<string> | undefined;
}

/** Verified InitializeResponse shape in Codex 0.173.0 (codexHome MUST stay backend-internal) */
export interface CodexInitializeResultMeta {
  readonly userAgent: string;
  readonly codexHome: string;
  readonly platformFamily: string;
  readonly platformOs: string;
}

export const codexInitializeResultMetaSchema = z
  .object({
    userAgent: z.string().min(1),
    codexHome: z.string().min(1),
    platformFamily: z.string().min(1),
    platformOs: z.string().min(1),
  })
  .strict();

/** Verified JSON-RPC wire framing in Codex 0.173.0 (omits "jsonrpc": "2.0" on wire) */
export const jsonRpcRequestIdSchema = z.union([z.string().min(1), z.number().int()]);

export const codexJsonRpcEnvelopeSchema = z.union([
  z
    .object({
      id: jsonRpcRequestIdSchema,
      method: z.string().min(1),
      params: z.unknown().optional(),
      trace: z
        .object({
          traceparent: z.string().nullable().optional(),
          tracestate: z.string().nullable().optional(),
        })
        .nullable()
        .optional(),
    })
    .strict(),
  z
    .object({
      method: z.string().min(1),
      params: z.unknown().optional(),
    })
    .strict(),
  z
    .object({
      id: jsonRpcRequestIdSchema,
      result: z.unknown(),
    })
    .strict(),
  z
    .object({
      id: jsonRpcRequestIdSchema,
      error: z
        .object({
          code: z.number().int(),
          message: z.string(),
          data: z.unknown().optional(),
        })
        .strict(),
    })
    .strict(),
]);

export type CodexJsonRpcEnvelope = z.infer<typeof codexJsonRpcEnvelopeSchema>;

/** Verified TurnStatus enum in Codex 0.173.0 (note camelCase 'inProgress') */
export const codexTurnStatusWireSchema = z.enum([
  'completed',
  'interrupted',
  'failed',
  'inProgress',
]);
export type CodexTurnStatusWire = z.infer<typeof codexTurnStatusWireSchema>;

/** Verified Thread identity fields from v2/Thread.ts in Codex 0.173.0 */
export const codexThreadIdentityWireSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  forkedFromId: z.string().nullable(),
  parentThreadId: z.string().nullable(),
});

/** Verified CommandExecutionApprovalDecision in Codex 0.173.0 */
export const codexCommandApprovalDecisionWireSchema = z.union([
  z.literal('accept'),
  z.literal('acceptForSession'),
  z.literal('decline'),
  z.literal('cancel'),
  z.object({
    acceptWithExecpolicyAmendment: z.object({
      execpolicy_amendment: z.array(z.string()),
    }),
  }),
  z.object({
    applyNetworkPolicyAmendment: z.object({
      network_policy_amendment: z.object({
        host: z.string(),
        action: z.enum(['allow', 'deny']),
      }),
    }),
  }),
]);
export type CodexCommandApprovalDecisionWire = z.infer<typeof codexCommandApprovalDecisionWireSchema>;

/** Verified FileChangeApprovalDecision in Codex 0.173.0 */
export const codexFileChangeApprovalDecisionWireSchema = z.enum([
  'accept',
  'acceptForSession',
  'decline',
  'cancel',
]);
export type CodexFileChangeApprovalDecisionWire = z.infer<typeof codexFileChangeApprovalDecisionWireSchema>;

/**
 * Verified CommandExecutionApprovalKind in Codex 0.173.0: "command" | "humanCommand" | "writeStdin".
 *
 * Protocol source (pinned @openai/codex@0.173.0, tag rust-v0.173.0):
 * - Generated `protocol/codex/ts/v2/CommandExecutionApprovalKind.ts` (`codex app-server generate-ts`),
 *   byte-identical to upstream `codex-rs/app-server-protocol/schema/typescript/v2/CommandExecutionApprovalKind.ts`.
 * - Generated `protocol/codex/json-schema/codex_app_server_protocol.schemas.json`
 *   -> `definitions.CommandExecutionApprovalKind` (`["command","writeStdin"]` | `["humanCommand"]`).
 * - Upstream Rust `codex-rs/app-server-protocol/src/protocol/v2/item.rs`:
 *   `pub enum CommandExecutionApprovalKind { Command, HumanCommand, WriteStdin }`.
 *
 * "mcpElicitation" is NOT a command-approval kind: MCP elicitations are the separate
 * server-originated method `mcpServer/elicitation/request` (`McpServerElicitationRequestParams`).
 * "stdin" is NOT a command-approval kind: stdin approvals use "writeStdin".
 */
export const codexCommandApprovalKindWireSchema = z.enum(['command', 'humanCommand', 'writeStdin']);
export type CodexCommandApprovalKindWire = z.infer<typeof codexCommandApprovalKindWireSchema>;

/** Verified item/commandExecution/requestApproval params in Codex 0.173.0 */
export const codexCommandApprovalParamsWireSchema = z.object({
  kind: codexCommandApprovalKindWireSchema,
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  itemId: z.string().min(1),
  startedAtMs: z.number().int(),
  approvalId: z.string().nullable().optional(),
  environmentId: z.string().nullable(),
  reason: z.string().nullable().optional(),
  command: z.string().nullable().optional(),
  cwd: z.string().nullable().optional(),
});

/** Verified item/fileChange/requestApproval params in Codex 0.173.0 */
export const codexFileChangeApprovalParamsWireSchema = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  itemId: z.string().min(1),
  startedAtMs: z.number().int(),
  reason: z.string().nullable().optional(),
  grantRoot: z.string().nullable().optional(),
});

/** Verified graceful shutdown admission rejection data (-32600) */
export const codexShutdownErrorDataSchema = z.object({
  reason: z.literal('serverShuttingDown'),
});

/** Authoritative 6-ID backend-internal session identity & lineage record */
export interface CodexSessionRecord {
  readonly clueSessionId: EntityId;
  readonly ownerUserId: EntityId;
  readonly workspaceRoot: string;
  readonly codexThreadId?: CodexThreadId | undefined;
  readonly codexSessionId?: CodexSessionId | undefined;
  readonly parentClueSessionId?: EntityId | undefined;
  readonly forkedFromCodexThreadId?: CodexThreadId | undefined;
  readonly activeCodexTurnId?: CodexTurnId | undefined;
  readonly lastCodexTurnId?: CodexTurnId | undefined;
  readonly status: AgentSessionStatus;
  readonly createdAt: Timestamp;
  readonly updatedAt: Timestamp;
}

/** Backend-internal pending approval correlation record */
export interface CodexPendingApprovalRecord {
  readonly clueApprovalId: UUID;
  readonly userId: EntityId;
  readonly clueSessionId: EntityId;
  readonly codexThreadId: CodexThreadId;
  readonly codexSessionId: CodexSessionId;
  readonly codexTurnId: CodexTurnId;
  readonly codexItemId: CodexItemId;
  readonly codexApprovalCallbackId?: CodexApprovalCallbackId | undefined;
  readonly rpcProcessId: CodexProcessId;
  readonly jsonRpcId: JsonRpcCorrelationId;
  readonly kind: AgentApprovalKind;
  readonly expiresAt: Timestamp;
}

/** Backend-internal per-user cost and token usage attribution record */
export interface CodexUsageAttributionRecord {
  readonly userId: EntityId;
  readonly clueSessionId: EntityId;
  readonly codexThreadId: CodexThreadId;
  readonly codexSessionId: CodexSessionId;
  readonly codexTurnId: CodexTurnId;
  readonly providerId: string;
  readonly modelId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens?: number | undefined;
  readonly durationMs: number;
  readonly recordedAt: Timestamp;
}

export const codexSessionRecordSchema = z
  .object({
    clueSessionId: z.string().min(1),
    ownerUserId: z.string().min(1),
    workspaceRoot: z.string().min(1),
    codexThreadId: z.string().min(1).optional(),
    codexSessionId: z.string().min(1).optional(),
    parentClueSessionId: z.string().min(1).optional(),
    forkedFromCodexThreadId: z.string().min(1).optional(),
    activeCodexTurnId: z.string().min(1).optional(),
    lastCodexTurnId: z.string().min(1).optional(),
    status: z.enum([
      'created',
      'idle',
      'running',
      'awaiting_approval',
      'cancelling',
      'suspended',
      'archived',
      'failed',
    ]),
    createdAt: z.number().int().positive(),
    updatedAt: z.number().int().positive(),
  })
  .strict();
