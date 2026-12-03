/**
 * Conformance manifest: which CLUE wire contracts are compared with which generated
 * Codex definitions, and which differences between them are intentional.
 *
 * Policy (see `docs/CODEX_PROTOCOL_CONFORMANCE.md`):
 * - Every structural difference between a mapped contract and its pinned generated
 *   definition must be declared here with a reason. Undeclared differences, and declared
 *   differences that no longer occur, both fail the check.
 * - Requiredness follows the generated JSON Schema `required` list (the wire-level
 *   deserialization contract). Value constraints such as `minLength` are CLUE-side and are
 *   outside the structural comparison.
 * - `projectProperties` restricts the comparison to the members CLUE models of a larger
 *   generated definition.
 *
 * This module is backend-internal and is not exported from `@clue/backend`.
 */

import { z } from 'zod';

import {
  codexClientInfoSchema,
  codexCommandApprovalDecisionWireSchema,
  codexCommandApprovalKindWireSchema,
  codexCommandApprovalParamsWireSchema,
  codexCommandApprovalResponseWireSchema,
  codexFileChangeApprovalDecisionWireSchema,
  codexFileChangeApprovalParamsWireSchema,
  codexFileChangeApprovalResponseWireSchema,
  codexHandshakeCapabilitiesSchema,
  codexInitializeParamsSchema,
  codexInitializeResultMetaSchema,
  codexJsonRpcEnvelopeSchema,
  codexJsonRpcErrorSchema,
  codexJsonRpcNotificationSchema,
  codexJsonRpcRequestSchema,
  codexJsonRpcResponseSchema,
  codexThreadIdentityWireSchema,
  codexTurnStatusWireSchema,
} from '../api/codex-protocol.contracts.js';
import type { DifferenceKind } from './codex-conformance-diff.js';

export interface IntentionalDifference {
  /**
   * JSON-pointer-like paths (`#`, `#/member`, `#/member/nested`). A path also matches every
   * difference below it. Segments are escaped as in JSON Pointer (`~0`, `~1`).
   */
  readonly paths: readonly string[];
  readonly kinds?: readonly DifferenceKind[];
  readonly reason: string;
}

export type ConformanceDirection = 'client-to-server' | 'server-to-client' | 'bidirectional';

export interface ConformanceMapping {
  readonly id: string;
  /**
   * `contract` compares a CLUE runtime schema with the generated definition.
   * `pinned-shape-assertion` compares a shape declared here (documentation evidence, not a
   * runtime contract) with the generated definition.
   */
  readonly kind: 'contract' | 'pinned-shape-assertion';
  readonly contractName: string;
  readonly contract: z.ZodTypeAny;
  /** Definition name as used by the generated bundles or per-type file titles. */
  readonly definition: string;
  readonly direction: ConformanceDirection;
  /** Set when the union variant order is protocol-significant (untagged enums). */
  readonly variantOrder?: 'significant' | 'insensitive';
  readonly projectProperties?: readonly string[];
  readonly intentionalDifferences?: readonly IntentionalDifference[];
}

/**
 * Differences between CLUE's closed handshake capabilities and the generated
 * `InitializeCapabilities`. They are declared once and reused for `InitializeParams`,
 * where the same capabilities object appears nested under `capabilities`.
 */
const handshakeCapabilityDifferences: readonly IntentionalDifference[] = [
  {
    paths: ['#'],
    kinds: ['additional-properties-changed'],
    reason:
      'CLUE closes the capabilities object so it can never advertise a capability it does not implement; the pinned server tolerates unknown capability fields.',
  },
  {
    paths: ['#/experimentalApi', '#/requestAttestation'],
    reason:
      'The generated schema declares optional booleans defaulting to false; CLUE pins both to the literal false and always sends them.',
  },
  {
    paths: ['#/requiredHumanApproval'],
    reason:
      'CLUE is not a human-approval client: it never advertises `requiredHumanApproval`, so `humanCommand` approvals must never be routed to it.',
  },
  {
    paths: ['#/explicitGatewayOauth', '#/mcpServerOpenaiFormElicitation', '#/extensions'],
    reason:
      'Gateway OAuth, the legacy `openai/form` MCP extension, and MCP extension settings are outside CLUE scope and are never advertised.',
  },
];

/** Re-roots intentional differences from `#` to the nested object at `prefix`. */
function nestedUnder(prefix: string, entries: readonly IntentionalDifference[]): readonly IntentionalDifference[] {
  return entries.map((entry) => ({
    ...entry,
    paths: entry.paths.map((path) => (path === '#' ? prefix : `${prefix}${path.slice(1)}`)),
  }));
}

const codexProtocolMappings: readonly ConformanceMapping[] = [
  {
    id: 'json-rpc-request',
    kind: 'contract',
    contractName: 'codexJsonRpcRequestSchema',
    contract: codexJsonRpcRequestSchema,
    definition: 'JSONRPCRequest',
    direction: 'bidirectional',
  },
  {
    id: 'json-rpc-notification',
    kind: 'contract',
    contractName: 'codexJsonRpcNotificationSchema',
    contract: codexJsonRpcNotificationSchema,
    definition: 'JSONRPCNotification',
    direction: 'bidirectional',
  },
  {
    id: 'json-rpc-response',
    kind: 'contract',
    contractName: 'codexJsonRpcResponseSchema',
    contract: codexJsonRpcResponseSchema,
    definition: 'JSONRPCResponse',
    direction: 'bidirectional',
  },
  {
    id: 'json-rpc-error',
    kind: 'contract',
    contractName: 'codexJsonRpcErrorSchema',
    contract: codexJsonRpcErrorSchema,
    definition: 'JSONRPCError',
    direction: 'bidirectional',
  },
  {
    id: 'json-rpc-envelope',
    kind: 'contract',
    contractName: 'codexJsonRpcEnvelopeSchema',
    contract: codexJsonRpcEnvelopeSchema,
    definition: 'JSONRPCMessage',
    direction: 'bidirectional',
    // `JSONRPCMessage` is `#[serde(untagged)]`: the first matching variant wins, so the
    // Request, Notification, Response, Error order is part of the wire contract.
    variantOrder: 'significant',
  },
  {
    id: 'initialize-client-info',
    kind: 'contract',
    contractName: 'codexClientInfoSchema',
    contract: codexClientInfoSchema,
    definition: 'ClientInfo',
    direction: 'client-to-server',
  },
  {
    id: 'initialize-capabilities',
    kind: 'contract',
    contractName: 'codexHandshakeCapabilitiesSchema',
    contract: codexHandshakeCapabilitiesSchema,
    definition: 'InitializeCapabilities',
    direction: 'client-to-server',
    intentionalDifferences: handshakeCapabilityDifferences,
  },
  {
    id: 'initialize-params',
    kind: 'contract',
    contractName: 'codexInitializeParamsSchema',
    contract: codexInitializeParamsSchema,
    definition: 'InitializeParams',
    direction: 'client-to-server',
    intentionalDifferences: nestedUnder('#/capabilities', handshakeCapabilityDifferences),
  },
  {
    id: 'initialize-response',
    kind: 'contract',
    contractName: 'codexInitializeResultMetaSchema',
    contract: codexInitializeResultMetaSchema,
    definition: 'InitializeResponse',
    direction: 'server-to-client',
  },
  {
    id: 'thread-identity',
    kind: 'contract',
    contractName: 'codexThreadIdentityWireSchema',
    contract: codexThreadIdentityWireSchema,
    definition: 'Thread',
    direction: 'server-to-client',
    // CLUE models only the identity members of `Thread`; the rest (preview, status, turns,
    // timestamps, ...) belong to Phase 7 mapping work.
    projectProperties: ['id', 'sessionId', 'forkedFromId', 'parentThreadId'],
  },
  {
    id: 'turn-status',
    kind: 'contract',
    contractName: 'codexTurnStatusWireSchema',
    contract: codexTurnStatusWireSchema,
    definition: 'TurnStatus',
    direction: 'server-to-client',
  },
  {
    id: 'command-approval-kind',
    kind: 'contract',
    contractName: 'codexCommandApprovalKindWireSchema',
    contract: codexCommandApprovalKindWireSchema,
    definition: 'CommandExecutionApprovalKind',
    direction: 'server-to-client',
  },
  {
    id: 'command-approval-decision',
    kind: 'contract',
    contractName: 'codexCommandApprovalDecisionWireSchema',
    contract: codexCommandApprovalDecisionWireSchema,
    definition: 'CommandExecutionApprovalDecision',
    direction: 'client-to-server',
  },
  {
    id: 'command-approval-params',
    kind: 'contract',
    contractName: 'codexCommandApprovalParamsWireSchema',
    contract: codexCommandApprovalParamsWireSchema,
    definition: 'CommandExecutionRequestApprovalParams',
    direction: 'server-to-client',
    intentionalDifferences: [
      {
        paths: [
          '#/commandActions',
          '#/networkApprovalContext',
          '#/proposedExecpolicyAmendment',
          '#/proposedNetworkPolicyAmendments',
        ],
        kinds: ['property-unmodeled'],
        reason:
          'Display and policy-amendment context is not part of CLUE approval handling yet; the members are optional and are preserved as unknown properties instead of being rejected.',
      },
    ],
  },
  {
    id: 'command-approval-response',
    kind: 'contract',
    contractName: 'codexCommandApprovalResponseWireSchema',
    contract: codexCommandApprovalResponseWireSchema,
    definition: 'CommandExecutionRequestApprovalResponse',
    direction: 'client-to-server',
  },
  {
    id: 'file-change-approval-decision',
    kind: 'contract',
    contractName: 'codexFileChangeApprovalDecisionWireSchema',
    contract: codexFileChangeApprovalDecisionWireSchema,
    definition: 'FileChangeApprovalDecision',
    direction: 'client-to-server',
  },
  {
    id: 'file-change-approval-params',
    kind: 'contract',
    contractName: 'codexFileChangeApprovalParamsWireSchema',
    contract: codexFileChangeApprovalParamsWireSchema,
    definition: 'FileChangeRequestApprovalParams',
    direction: 'server-to-client',
  },
  {
    id: 'file-change-approval-response',
    kind: 'contract',
    contractName: 'codexFileChangeApprovalResponseWireSchema',
    contract: codexFileChangeApprovalResponseWireSchema,
    definition: 'FileChangeRequestApprovalResponse',
    direction: 'client-to-server',
  },
];

/**
 * Shapes asserted against the generated definitions to keep the provider documentation in
 * `docs/CODEX_PROTOCOL_VERIFICATION.md` §6 verifiable. They are not runtime contracts.
 */
const pinnedGatewayAuthShape = z.union([
  z.object({ mode: z.literal('none') }),
  z.object({ mode: z.literal('environmentVariable'), envKey: z.string() }),
  z.object({ mode: z.literal('externallyConfigured'), envKey: z.string().nullable().optional() }),
]);

const pinnedProviderSettingsShape = z.union([
  z.object({ type: z.literal('openai') }),
  z.object({ type: z.literal('customGateway'), auth: pinnedGatewayAuthShape }),
  z.object({
    type: z.literal('bedrock'),
    profile: z.string().nullable().optional(),
    region: z.string().nullable().optional(),
  }),
  z.object({
    type: z.literal('gcp'),
    projectId: z.string().nullable().optional(),
    location: z.string().nullable().optional(),
    credentialFile: z.string().nullable().optional(),
  }),
]);

const pinnedProviderSettingsPatchShape = z.union([
  z
    .object({
      type: z.literal('customGateway'),
      providerId: z.string().nullable().optional(),
      name: z.string().optional(),
      baseUrl: z.string().nullable().optional(),
      envKey: z.string().nullable().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('bedrock'),
      providerId: z.enum(['amazon-bedrock', 'amazon-bedrock-runtime']),
      profile: z.string().nullable().optional(),
      region: z.string().nullable().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('gcp'),
      providerId: z.literal('gcp'),
      projectId: z.string().nullable().optional(),
      location: z.string().nullable().optional(),
      credentialFile: z.string().nullable().optional(),
    })
    .strict(),
]);

const pinnedShapeAssertions: readonly ConformanceMapping[] = [
  {
    id: 'pinned-provider-settings',
    kind: 'pinned-shape-assertion',
    contractName: 'pinned ProviderSettings shape (documentation assertion)',
    contract: pinnedProviderSettingsShape,
    definition: 'ProviderSettings',
    direction: 'server-to-client',
  },
  {
    id: 'pinned-gateway-auth',
    kind: 'pinned-shape-assertion',
    contractName: 'pinned GatewayAuth shape (documentation assertion)',
    contract: pinnedGatewayAuthShape,
    definition: 'GatewayAuth',
    direction: 'server-to-client',
  },
  {
    id: 'pinned-provider-settings-patch',
    kind: 'pinned-shape-assertion',
    contractName: 'pinned ProviderSettingsPatch shape (documentation assertion)',
    contract: pinnedProviderSettingsPatchShape,
    definition: 'ProviderSettingsPatch',
    direction: 'client-to-server',
  },
  {
    id: 'pinned-model-provider-summary-base-url',
    kind: 'pinned-shape-assertion',
    contractName: 'pinned ModelProviderSummary.baseUrl shape (documentation assertion)',
    contract: z.object({ baseUrl: z.string().nullable().optional() }),
    definition: 'ModelProviderSummary',
    direction: 'server-to-client',
    projectProperties: ['baseUrl'],
  },
];

export const CODEX_PROTOCOL_CONFORMANCE_MANIFEST: readonly ConformanceMapping[] = [
  ...codexProtocolMappings,
  ...pinnedShapeAssertions,
];
