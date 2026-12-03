/**
 * Backend-internal verified OpenAI Codex App Server protocol contracts (pinned to v0.173.0).
 *
 * SECURITY & BOUNDARY INVARIANT:
 * This module is strictly backend-internal. Nothing exported here (Codex thread/session/turn IDs,
 * JSON-RPC correlation IDs, CODEX_HOME paths, or process identifiers) may be re-exported
 * from @clue/shared or exposed to @clue/frontend.
 */

import { isDeepStrictEqual } from 'node:util';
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

/**
 * Verified `initialize.params.clientInfo` shape in Codex 0.173.0 (`ClientInfo`).
 * `name` and `version` are required; `title` is optional and nullable.
 */
export const codexClientInfoSchema = z.object({
  name: z.string().min(1),
  title: z.string().nullable().optional(),
  version: z.string().min(1),
});

/**
 * Capabilities CLUE advertises in `initialize.params.capabilities` (Codex 0.173.0
 * `InitializeCapabilities`).
 *
 * CLUE never opts into experimental or attestation features, so `experimentalApi` and
 * `requestAttestation` are pinned to `false`. The object is intentionally closed:
 * `requiredHumanApproval`, `explicitGatewayOauth`, `mcpServerOpenaiFormElicitation`,
 * `extensions`, and any future capability are rejected here so CLUE can never advertise
 * a capability it does not implement. The pinned server tolerates unknown capability
 * fields, but tolerating them would let an unsupported capability reach the wire.
 */
export const codexHandshakeCapabilitiesSchema = z
  .object({
    experimentalApi: z.literal(false),
    requestAttestation: z.literal(false),
    optOutNotificationMethods: z.array(z.string()).nullable().optional(),
  })
  .strict();

export type CodexHandshakeCapabilities = Readonly<z.infer<typeof codexHandshakeCapabilitiesSchema>>;

/** The exact capabilities object CLUE sends during `initialize`. */
export const CLUE_CODEX_HANDSHAKE_CAPABILITIES: CodexHandshakeCapabilities = {
  experimentalApi: false,
  requestAttestation: false,
};

/** Verified `initialize.params` shape in Codex 0.173.0 (`InitializeParams`). */
export const codexInitializeParamsSchema = z.object({
  clientInfo: codexClientInfoSchema,
  capabilities: codexHandshakeCapabilitiesSchema.nullable().optional(),
});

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
  .passthrough();

/**
 * Verified JSON-RPC wire framing in Codex 0.173.0.
 *
 * Wire facts (pinned `@openai/codex@0.173.0`, tag `rust-v0.173.0`,
 * `codex-rs/app-server-protocol/src/rpc.rs` and generated `JSONRPC*.json`):
 * - `"jsonrpc": "2.0"` is neither sent nor expected.
 * - `RequestId` is `string | i64` (any string, including the empty string).
 * - `JSONRPCMessage` is `#[serde(untagged)]` with the variant order
 *   Request, Notification, Response, Error. A frame carrying both `id` and `method`
 *   is therefore a request; the first matching variant wins.
 * - None of the envelope structs uses `deny_unknown_fields`, so unknown members are
 *   ignored by the server.
 *
 * CLUE mirrors that structure exactly (see `docs/CODEX_PROTOCOL_CONFORMANCE.md`):
 * - required members, their types, and the variant order stay strict;
 * - unknown members are preserved (`.passthrough()`), never rejected;
 * - `result` is required but may be any JSON value, including `null`.
 */
export const jsonRpcRequestIdSchema = z.union([z.string(), z.number().int()]);

/**
 * A required member whose value may be any JSON value. `z.unknown()` alone would make
 * the member optional (it accepts `undefined`), which would accept a response that is
 * missing `result` even though the pinned `JSONRPCResponse` requires it.
 */
const codexJsonRpcRequiredValueSchema = z.custom<unknown>((value) => value !== undefined, {
  message: 'Required',
});

export const codexJsonRpcTraceContextSchema = z
  .object({
    traceparent: z.string().nullable().optional(),
    tracestate: z.string().nullable().optional(),
  })
  .passthrough();

export const codexJsonRpcRequestSchema = z
  .object({
    id: jsonRpcRequestIdSchema,
    method: z.string(),
    params: z.unknown().optional(),
    trace: codexJsonRpcTraceContextSchema.nullable().optional(),
  })
  .passthrough();

export const codexJsonRpcNotificationSchema = z
  .object({
    method: z.string(),
    params: z.unknown().optional(),
  })
  .passthrough();

export const codexJsonRpcResponseSchema = z
  .object({
    id: jsonRpcRequestIdSchema,
    result: codexJsonRpcRequiredValueSchema,
  })
  .passthrough();

export const codexJsonRpcErrorSchema = z
  .object({
    id: jsonRpcRequestIdSchema,
    error: z
      .object({
        code: z.number().int(),
        message: z.string(),
        data: z.unknown().optional(),
      })
      .passthrough(),
  })
  .passthrough();

/** Variant order mirrors the pinned `JSONRPCMessage` untagged enum and is significant. */
export const codexJsonRpcEnvelopeSchema = z.union([
  codexJsonRpcRequestSchema,
  codexJsonRpcNotificationSchema,
  codexJsonRpcResponseSchema,
  codexJsonRpcErrorSchema,
]);

export type CodexJsonRpcEnvelope = z.infer<typeof codexJsonRpcEnvelopeSchema>;

/**
 * JSON-RPC error codes defined by the pinned app server
 * (`codex-rs/app-server/src/error_code.rs`, `codex-rs/app-server-transport/src/transport/mod.rs`).
 *
 * `overloaded` (`-32001`) is emitted with `data: null` when the server rejects a request
 * before it reaches a handler (for example a full inbound queue). The pinned protocol
 * does not specify retry, backoff, or idempotency semantics for it, so CLUE only records
 * the code; it implements no retry behaviour.
 */
export const CODEX_JSON_RPC_ERROR_CODES = {
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  overloaded: -32001,
} as const;

/** Verified TurnStatus enum in Codex 0.173.0 (note camelCase 'inProgress') */
export const codexTurnStatusWireSchema = z.enum([
  'completed',
  'interrupted',
  'failed',
  'inProgress',
]);
export type CodexTurnStatusWire = z.infer<typeof codexTurnStatusWireSchema>;

/**
 * Verified Thread identity fields from `v2/Thread` in Codex 0.173.0.
 *
 * The generated JSON Schema for `Thread` lists only `id` and `sessionId` as required;
 * `forkedFromId` and `parentThreadId` are nullable and may be omitted (the pinned server
 * serializes them as `null`, but the generated wire schema permits absence). CLUE follows
 * the generated schema so a valid server payload is never rejected.
 */
export const codexThreadIdentityWireSchema = z
  .object({
    id: z.string().min(1),
    sessionId: z.string().min(1),
    forkedFromId: z.string().nullable().optional(),
    parentThreadId: z.string().nullable().optional(),
  })
  .passthrough();

const acceptDecision = z.literal('accept');
const acceptForSessionDecision = z.literal('acceptForSession');
const declineDecision = z.literal('decline');
const cancelDecision = z.literal('cancel');

/**
 * Verified CommandExecutionApprovalDecision in Codex 0.173.0.
 * The two object variants are closed by the pinned schema (`additionalProperties: false`);
 * their nested payload objects are open.
 */
export const codexCommandApprovalDecisionWireSchema = z.union([
  acceptDecision,
  acceptForSessionDecision,
  declineDecision,
  cancelDecision,
  z
    .object({
      acceptWithExecpolicyAmendment: z.object({
        execpolicy_amendment: z.array(z.string()),
      }),
    })
    .strict(),
  z
    .object({
      applyNetworkPolicyAmendment: z.object({
        network_policy_amendment: z.object({
          host: z.string(),
          action: z.enum(['allow', 'deny']),
        }),
      }),
    })
    .strict(),
]);
export type CodexCommandApprovalDecisionWire = z.infer<typeof codexCommandApprovalDecisionWireSchema>;

/**
 * The only decisions the pinned server accepts for a `humanCommand` approval.
 *
 * Verified in three pinned artifacts:
 * - generated `CommandExecutionApprovalKind` schema description: "Only `accept`, `decline`,
 *   and `cancel` are valid. Requires the `requiredHumanApproval` initialize capability.";
 * - `codex-rs/app-server/README.md` ("Managed human command checkpoints");
 * - `codex-rs/core/src/tools/approvals.rs` (a human checkpoint offers Approved / denied /
 *   Abort) and `codex-rs/core/src/state/turn.rs` (`PendingApproval::validate` replaces any
 *   other decision with a denial).
 */
export const codexHumanCommandApprovalDecisionWireSchema = z.enum([
  acceptDecision.value,
  declineDecision.value,
  cancelDecision.value,
]);

export type CodexHumanCommandApprovalDecisionWire = z.infer<
  typeof codexHumanCommandApprovalDecisionWireSchema
>;

/** The decisions offered by the pinned core for writeStdin prompts. */
const codexWriteStdinApprovalDecisionWireSchema = z.enum([acceptDecision.value, cancelDecision.value]);

/**
 * Verified FileChangeApprovalDecision in Codex 0.173.0.
 *
 * File-change approvals have no `kind`; all four decisions are valid for every request.
 */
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

/** Capabilities a client must advertise before the pinned server routes a kind to it. */
export const CODEX_HUMAN_COMMAND_REQUIRED_CAPABILITIES = [
  'experimentalApi',
  'requiredHumanApproval',
] as const;

/** The capability subset that decides whether the server may route an approval kind to a client. */
export interface CodexAdvertisedCapabilities {
  readonly experimentalApi: boolean;
  readonly requiredHumanApproval?: boolean | undefined;
}

/**
 * Whether the pinned server may route `kind` approvals to a client advertising `capabilities`.
 *
 * `humanCommand` is delivered only to connections that initialized with both
 * `experimentalApi: true` and `requiredHumanApproval: true`
 * (`codex-rs/app-server/src/request_processors/initialize_processor.rs`: the capability is
 * honoured only when `experimental_api_enabled && capabilities.required_human_approval`).
 * `command` and `writeStdin` have no capability requirement.
 */
export function isCodexCommandApprovalKindSupported(
  kind: CodexCommandApprovalKindWire,
  capabilities: CodexAdvertisedCapabilities
): boolean {
  if (kind === 'command' || kind === 'writeStdin') {
    return true;
  }
  return (
    kind === 'humanCommand' &&
    capabilities.experimentalApi === true &&
    capabilities.requiredHumanApproval === true
  );
}

/** The decision schema that is valid for a given approval kind. */
export function codexCommandApprovalDecisionSchemaForKind(
  kind: CodexCommandApprovalKindWire
): z.ZodType<CodexCommandApprovalDecisionWire> {
  switch (kind) {
    case 'humanCommand': return codexHumanCommandApprovalDecisionWireSchema;
    case 'writeStdin': return codexWriteStdinApprovalDecisionWireSchema;
    case 'command': return codexCommandApprovalDecisionWireSchema;
  }
}

/** Verified CommandExecutionRequestApprovalResponse in Codex 0.173.0 (`{ decision }`). */
export const codexCommandApprovalResponseWireSchema = z.object({
  decision: codexCommandApprovalDecisionWireSchema,
});

/** Verified FileChangeRequestApprovalResponse in Codex 0.173.0 (`{ decision }`). */
export const codexFileChangeApprovalResponseWireSchema = z.object({
  decision: codexFileChangeApprovalDecisionWireSchema,
});

export type CodexApprovalDecisionRejectionReason =
  | 'unsupported_approval_kind'
  | 'invalid_decision_for_kind';

export type CodexCommandApprovalDecisionValidation =
  | { readonly ok: true; readonly response: { readonly decision: CodexCommandApprovalDecisionWire } }
  | {
      readonly ok: false;
      readonly reason: CodexApprovalDecisionRejectionReason;
      readonly issues: readonly string[];
    };

/**
 * Runtime guard for the response to `item/commandExecution/requestApproval`.
 *
 * - `unsupported_approval_kind`: the pinned server must not route this kind to CLUE
 *   (CLUE advertises neither `experimentalApi` nor `requiredHumanApproval`). No decision
 *   is produced; the caller must not answer with a decision.
 * - `invalid_decision_for_kind`: the decision is malformed, outside the kind's set,
 *   or absent from a supplied request's `availableDecisions`. The latter is an
 *   experimental list of complete decisions (including amendment payloads), so matching
 *   compares their validated values, not just their variant names. A malformed list fails
 *   closed; an absent or null list falls back to kind validation. The fourth argument
 *   should be the original parsed request params when available.
 *
 * The general wire enum permits all six variants for command. Pinned core explicitly
 * restricts humanCommand and offers only accept/cancel for writeStdin; app-server does
 * not itself enforce membership in availableDecisions.
 */
export function validateCodexCommandApprovalDecision(
  kind: CodexCommandApprovalKindWire,
  decision: unknown,
  capabilities: CodexAdvertisedCapabilities = CLUE_CODEX_HANDSHAKE_CAPABILITIES,
  request?: Readonly<Record<string, unknown>>
): CodexCommandApprovalDecisionValidation {
  if (!isCodexCommandApprovalKindSupported(kind, capabilities)) {
    return {
      ok: false,
      reason: 'unsupported_approval_kind',
      issues: [
        `Approval kind "${kind}" is unknown or requires the ${CODEX_HUMAN_COMMAND_REQUIRED_CAPABILITIES.join(' and ')} initialize capabilities.`,
      ],
    };
  }

  // The caller's kind and the original request params must describe the same request.
  // The protocol defaults an omitted kind to "command"; malformed or mismatched kinds
  // must fail closed rather than allowing a broader decision schema to be selected.
  if (request !== undefined) {
    const requestKind = z
      .object({ kind: codexCommandApprovalKindWireSchema.default('command') })
      .passthrough()
      .safeParse(request);
    if (!requestKind.success) {
      return {
        ok: false,
        reason: 'invalid_decision_for_kind',
        issues: requestKind.error.issues.map(
          (issue) => `request.kind: ${issue.message}`
        ),
      };
    }
    if (requestKind.data.kind !== kind) {
      return {
        ok: false,
        reason: 'invalid_decision_for_kind',
        issues: [`Request kind "${requestKind.data.kind}" does not match validator kind "${kind}".`],
      };
    }
  }

  const parsed = codexCommandApprovalDecisionSchemaForKind(kind).safeParse(decision);
  if (!parsed.success) {
    return {
      ok: false,
      reason: 'invalid_decision_for_kind',
      issues: parsed.error.issues.map(
        (issue) => `${issue.path.length > 0 ? issue.path.join('.') : '(root)'}: ${issue.message}`
      ),
    };
  }

  if (request?.availableDecisions != null) {
    const available = z.array(codexCommandApprovalDecisionWireSchema).safeParse(request.availableDecisions);
    if (!available.success) {
      return {
        ok: false,
        reason: 'invalid_decision_for_kind',
        issues: available.error.issues.map(
          (issue) => `availableDecisions${issue.path.length > 0 ? `.${issue.path.join('.')}` : ''}: ${issue.message}`
        ),
      };
    }
    if (!available.data.some((offered) => isDeepStrictEqual(offered, parsed.data))) {
      return {
        ok: false,
        reason: 'invalid_decision_for_kind',
        issues: ['Decision is not among the request’s availableDecisions.'],
      };
    }
  }

  return { ok: true, response: { decision: parsed.data } };
}

/**
 * Verified item/commandExecution/requestApproval params in Codex 0.173.0.
 *
 * Requiredness follows the generated JSON Schema: `kind` defaults to `"command"` and
 * `environmentId` defaults to `null` for older servers, so both may be omitted.
 * The generated schema also defines the optional members `commandActions`,
 * `networkApprovalContext`, `proposedExecpolicyAmendment`, and
 * `proposedNetworkPolicyAmendments`; CLUE does not model them and preserves them as
 * unknown members (see `docs/CODEX_PROTOCOL_CONFORMANCE.md`). The experimental
 * `availableDecisions` is also preserved here and validated by the decision guard when
 * the request params are passed to it.
 */
export const codexCommandApprovalParamsWireSchema = z
  .object({
    kind: codexCommandApprovalKindWireSchema.default('command'),
    threadId: z.string().min(1),
    turnId: z.string().min(1),
    itemId: z.string().min(1),
    startedAtMs: z.number().int(),
    approvalId: z.string().nullable().optional(),
    environmentId: z.string().nullable().default(null),
    reason: z.string().nullable().optional(),
    command: z.string().nullable().optional(),
    cwd: z.string().nullable().optional(),
  })
  .passthrough();

/** Verified item/fileChange/requestApproval params in Codex 0.173.0 */
export const codexFileChangeApprovalParamsWireSchema = z
  .object({
    threadId: z.string().min(1),
    turnId: z.string().min(1),
    itemId: z.string().min(1),
    startedAtMs: z.number().int(),
    reason: z.string().nullable().optional(),
    grantRoot: z.string().nullable().optional(),
  })
  .passthrough();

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
