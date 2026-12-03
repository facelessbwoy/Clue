# CLUE — Codex Protocol Conformance (`@openai/codex@0.173.0`)

> **Purpose:** Make the handwritten Codex wire contracts in `clue/backend/src/api/codex-protocol.contracts.ts` *provably* conformant to the protocol of the pinned CLI, and fail CI when they drift.

---

## 1. What the Check Does

`codex app-server generate-json-schema` emits the authoritative JSON Schema of the pinned app-server protocol. The conformance check loads every generated schema under `clue/backend/protocol/codex/json-schema/`, converts each mapped definition and each CLUE Zod contract into a small structural model, and diffs them.

A mapping passes only when **all** of the following hold:

1. every structural difference is declared as intentional in the manifest, with a reason;
2. no declared difference is stale (each declaration must still match at least one difference);
3. the generated definition exists and is unambiguous (all generated copies are structurally identical);
4. the installed `@openai/codex` version equals `PINNED_CODEX_CLI_VERSION`.

Anything the model cannot represent (Zod transforms, recursive `$ref`s, unsupported JSON Schema keywords) is an error, never a silent skip.

## 2. Commands

```bash
# 1. Generate the gitignored artifacts from the pinned binary
npm --workspace=@clue/backend run codex:generate-schemas

# 2. Compare the contracts with the generated schemas (exit 0 = conformant)
npm --workspace=@clue/backend run codex:check-conformance

# Optional: machine-readable report / alternate schema directory
node backend/dist/protocol/codex-conformance-cli.js --json
node backend/dist/protocol/codex-conformance-cli.js --schema-dir <dir>
```

Exit codes: `0` conformant, `1` conformance or pinned-version failure, `2` usage or artifact-loading error.

CI runs steps 1 and 2 in the **"Generate pinned Codex protocol schemas"** step of `.github/workflows/ci.yml`. The backend test suite (`backend/src/tests/codex-conformance.test.ts`) repeats the positive check, proves that deliberately altered copies of the generated artifacts fail, and generates the schemas on demand when the gitignored directory is absent.

## 3. What Is Compared

| Compared | Ignored |
| :--- | :--- |
| Required vs. optional members (generated `required` list; Zod `isOptional()`) | Descriptions, titles, `$schema`, file names, member order |
| Member types, nullability, integer vs. number | Value constraints (`minLength`, `format`, `pattern`, refinements) |
| Enum values and literals | Documentation-only assertions |
| Schema defaults (`default`) | |
| Object `additionalProperties`: allowed / forbidden / typed | Zod strip and passthrough both mean *allowed* |
| Array items, union variants, and (where declared) union variant order | Union variant order unless the mapping declares it significant |

Requiredness follows the generated JSON Schema `required` list, because that is the wire-level deserialization contract. Value constraints are CLUE-side policy and are covered by `backend/src/tests/codex-contracts.test.ts` instead.

## 4. Mappings

| Mapping | CLUE contract | Generated definition | Direction | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `json-rpc-request` | `codexJsonRpcRequestSchema` | `JSONRPCRequest` | bidirectional | |
| `json-rpc-notification` | `codexJsonRpcNotificationSchema` | `JSONRPCNotification` | bidirectional | |
| `json-rpc-response` | `codexJsonRpcResponseSchema` | `JSONRPCResponse` | bidirectional | `result` required, any JSON value |
| `json-rpc-error` | `codexJsonRpcErrorSchema` | `JSONRPCError` | bidirectional | |
| `json-rpc-envelope` | `codexJsonRpcEnvelopeSchema` | `JSONRPCMessage` | bidirectional | Untagged enum: variant order is significant |
| `initialize-client-info` | `codexClientInfoSchema` | `ClientInfo` | client → server | |
| `initialize-capabilities` | `codexHandshakeCapabilitiesSchema` | `InitializeCapabilities` | client → server | Intentional differences below |
| `initialize-params` | `codexInitializeParamsSchema` | `InitializeParams` | client → server | Reuses the capabilities declarations under `#/capabilities` |
| `initialize-response` | `codexInitializeResultMetaSchema` | `InitializeResponse` | server → client | |
| `thread-identity` | `codexThreadIdentityWireSchema` | `Thread` | server → client | Projected to `id`, `sessionId`, `forkedFromId`, `parentThreadId` |
| `turn-status` | `codexTurnStatusWireSchema` | `TurnStatus` | server → client | |
| `command-approval-kind` | `codexCommandApprovalKindWireSchema` | `CommandExecutionApprovalKind` | server → client | |
| `command-approval-decision` | `codexCommandApprovalDecisionWireSchema` | `CommandExecutionApprovalDecision` | client → server | |
| `command-approval-params` | `codexCommandApprovalParamsWireSchema` | `CommandExecutionRequestApprovalParams` | server → client | Intentional differences below |
| `command-approval-response` | `codexCommandApprovalResponseWireSchema` | `CommandExecutionRequestApprovalResponse` | client → server | |
| `file-change-approval-decision` | `codexFileChangeApprovalDecisionWireSchema` | `FileChangeApprovalDecision` | client → server | |
| `file-change-approval-params` | `codexFileChangeApprovalParamsWireSchema` | `FileChangeRequestApprovalParams` | server → client | |
| `file-change-approval-response` | `codexFileChangeApprovalResponseWireSchema` | `FileChangeRequestApprovalResponse` | client → server | |

Four additional **pinned-shape assertions** (`kind: 'pinned-shape-assertion'`) compare shapes declared in the manifest—not runtime contracts—with `ProviderSettings`, `GatewayAuth`, `ProviderSettingsPatch`, and `ModelProviderSummary.baseUrl`. They keep the provider statements in `CODEX_PROTOCOL_VERIFICATION.md` §6 verifiable.

## 5. Declared Intentional Differences

| Mapping | Path(s) | Difference | Reason |
| :--- | :--- | :--- | :--- |
| `initialize-capabilities`, `initialize-params` | `#` / `#/capabilities` | `additionalProperties`: CLUE forbidden, generated allowed | CLUE closes the capabilities object so it can never advertise a capability it does not implement. |
| `initialize-capabilities`, `initialize-params` | `experimentalApi`, `requestAttestation` | CLUE required literal `false`; generated optional boolean defaulting to `false` | CLUE always sends both as `false`. |
| `initialize-capabilities`, `initialize-params` | `requiredHumanApproval` | Not modelled | CLUE is not a human-approval client; `humanCommand` approvals must never be routed to it. |
| `initialize-capabilities`, `initialize-params` | `explicitGatewayOauth`, `mcpServerOpenaiFormElicitation`, `extensions` | Not modelled | Outside CLUE scope; never advertised. |
| `command-approval-params` | `commandActions`, `networkApprovalContext`, `proposedExecpolicyAmendment`, `proposedNetworkPolicyAmendments` | Not modelled | Optional display/policy context; preserved as unknown members rather than rejected. |

## 6. Failure Modes

| Failure | Report line | Exit code |
| :--- | :--- | :--- |
| Undeclared structural difference | `UNEXPECTED <kind> at <path>` | 1 |
| Declared difference that no longer occurs | `STALE intentional difference` | 1 |
| Mapped definition missing | `error: definition-not-found` | 1 |
| Generated copies disagree | `error: ambiguous-definition` | 1 |
| Installed `@openai/codex` differs from the pin | `Pinned @openai/codex version mismatch` | 1 |
| Schema directory missing / unreadable | `Generated schema directory not found` | 2 |
| Unrepresentable construct | `UnsupportedProtocolShapeError` | 1 |

The generated v1 bundle references v2 definitions as `#/definitions/v2/X`, while the v2 bundle defines them as `X`. The loader resolves a reference inside its own file first, then by name across the other files, and fails if that fallback is not structurally unique.

## 7. Limits

- The check proves **structural** conformance of the mapped definitions only. It does not prove runtime behaviour, and it does not cover definitions that are not mapped (method lists, item payloads, config schemas).
- A member's absence from the generated schema is not proof that the server never sends it: source-marked experimental members such as `additionalPermissions` and `availableDecisions` on `CommandExecutionRequestApprovalParams` are omitted by the generator. In 0.173.0, `availableDecisions` is sent even to non-experimental connections; it is preserved in passthrough params and the decision guard checks it when the caller passes the request. This runtime restriction is outside the generated structural conformance check.
- Zod strip and passthrough are both modelled as *allowed*; the difference between dropping and preserving an unknown member is a CLUE behaviour, asserted in `codex-contracts.test.ts`.

## 8. Files

| File | Role |
| :--- | :--- |
| `clue/backend/src/protocol/codex-conformance-shape.ts` | Structural model; Zod and JSON Schema describers |
| `clue/backend/src/protocol/codex-conformance-diff.ts` | Order-insensitive structural diff |
| `clue/backend/src/protocol/codex-conformance-generated.ts` | Generated-artifact loader and reference resolution |
| `clue/backend/src/protocol/codex-conformance-manifest.ts` | Mappings and intentional differences |
| `clue/backend/src/protocol/codex-conformance.ts` | Runner and report |
| `clue/backend/src/protocol/codex-conformance-cli.ts` | CLI used by `codex:check-conformance` |
| `clue/backend/src/tests/codex-conformance.test.ts` | Positive check, altered-fixture negatives, model unit tests |
