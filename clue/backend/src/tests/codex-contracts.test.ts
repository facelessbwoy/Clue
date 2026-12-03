/**
 * Backend-internal tests for Phase 5 Step 1 Codex 0.173.0 Protocol Contracts,
 * 6-ID Separation, Pinned Version Manifest, and Provider Compatibility Contracts.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  agentApprovalKindSchema,
  asEntityId,
  asTimestamp,
  asUUID,
} from '@clue/shared';
import * as backendPublicApi from '../index.js';
import {
  asCodexThreadId,
  asCodexSessionId,
  asCodexTurnId,
  asCodexItemId,
  asCodexProcessId,
  asCodexApprovalCallbackId,
  PINNED_CODEX_CLI_VERSION,
  CLUE_CODEX_HANDSHAKE_CAPABILITIES,
  CODEX_JSON_RPC_ERROR_CODES,
  CODEX_HUMAN_COMMAND_REQUIRED_CAPABILITIES,
  codexClientInfoSchema,
  codexHandshakeCapabilitiesSchema,
  codexInitializeParamsSchema,
  codexJsonRpcRequestSchema,
  codexJsonRpcNotificationSchema,
  codexJsonRpcResponseSchema,
  codexJsonRpcErrorSchema,
  codexJsonRpcEnvelopeSchema,
  codexTurnStatusWireSchema,
  codexThreadIdentityWireSchema,
  codexCommandApprovalDecisionWireSchema,
  codexHumanCommandApprovalDecisionWireSchema,
  codexFileChangeApprovalDecisionWireSchema,
  codexCommandApprovalKindWireSchema,
  codexCommandApprovalParamsWireSchema,
  codexFileChangeApprovalParamsWireSchema,
  codexCommandApprovalResponseWireSchema,
  codexFileChangeApprovalResponseWireSchema,
  codexInitializeResultMetaSchema,
  codexShutdownErrorDataSchema,
  codexSessionRecordSchema,
  isCodexCommandApprovalKindSupported,
  codexCommandApprovalDecisionSchemaForKind,
  validateCodexCommandApprovalDecision,
  type CodexSessionRecord,
  type CodexPendingApprovalRecord,
} from '../api/codex-protocol.contracts.js';
import { providerCodexCompatibilitySchema } from '../api/provider-compatibility.contracts.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const backendRoot = resolve(__dirname, '..', '..');

describe('Backend Codex Protocol Verification & Compatibility Contracts', () => {
  it('does not re-export backend-internal Codex wire contracts from @clue/backend', () => {
    for (const restrictedExport of [
      'PINNED_CODEX_CLI_VERSION',
      'codexJsonRpcEnvelopeSchema',
      'codexCommandApprovalKindWireSchema',
      'providerCodexCompatibilitySchema',
      'asCodexThreadId',
      'CODEX_JSON_RPC_ERROR_CODES',
      'CLUE_CODEX_HANDSHAKE_CAPABILITIES',
      'codexHandshakeCapabilitiesSchema',
      'codexInitializeParamsSchema',
      'validateCodexCommandApprovalDecision',
      // The conformance machinery is backend-internal tooling as well.
      'runCodexProtocolConformance',
      'CODEX_PROTOCOL_CONFORMANCE_MANIFEST',
    ]) {
      assert.equal(restrictedExport in backendPublicApi, false);
    }
  });
  it('pins exact @openai/codex version and configures on-demand gitignored schema generation', () => {
    const backendPkg = JSON.parse(
      readFileSync(resolve(backendRoot, 'package.json'), 'utf8')
    ) as {
      dependencies?: Record<string, string>;
      scripts?: Record<string, string>;
    };

    const declaredVersion = backendPkg.dependencies?.['@openai/codex'];
    assert.equal(declaredVersion, PINNED_CODEX_CLI_VERSION);
    assert.equal(declaredVersion?.startsWith('^'), false);
    assert.equal(declaredVersion?.startsWith('~'), false);
    assert.notEqual(declaredVersion, 'latest');

    assert.ok(backendPkg.scripts?.['codex:generate-schemas']?.includes('generate-ts'));
    assert.ok(backendPkg.scripts?.['codex:generate-schemas']?.includes('generate-json-schema'));
    assert.ok(
      backendPkg.scripts?.['codex:check-conformance']?.includes('codex-conformance-cli'),
      'The backend must expose a script that runs the pinned-schema conformance check'
    );

    const gitignore = readFileSync(resolve(backendRoot, '..', '.gitignore'), 'utf8');
    assert.equal(gitignore.includes('backend/protocol/codex/'), true);
    assert.equal(existsSync(resolve(backendRoot, 'src/api/codex-protocol.contracts.ts')), true);
    assert.equal(existsSync(resolve(backendRoot, 'src/protocol/codex-conformance.ts')), true);
  });

  it('maintains distinct non-interchangeable identifiers across CLUE and Codex lifecycles', () => {
    const clueSessionId = asEntityId('clue-sess-001');
    const codexThreadId = asCodexThreadId('01950000-0000-7000-8000-000000000101');
    const forkedThreadId = asCodexThreadId('01950000-0000-7000-8000-000000000102');
    const codexSessionId = asCodexSessionId('01950000-0000-7000-8000-000000000100');
    const codexTurnId = asCodexTurnId('01950000-0000-7000-8000-000000000201');
    const clueApprovalId = asUUID('123e4567-e89b-12d3-a456-426614174000');
    const codexItemId = asCodexItemId('item_01');

    const forkedSession: CodexSessionRecord = {
      clueSessionId,
      ownerUserId: asEntityId('user-1'),
      workspaceRoot: '/workspaces/user-1/repo',
      codexThreadId: forkedThreadId,
      codexSessionId,
      parentClueSessionId: asEntityId('clue-sess-000'),
      forkedFromCodexThreadId: codexThreadId,
      activeCodexTurnId: codexTurnId,
      status: 'running',
      createdAt: asTimestamp(1733196000000),
      updatedAt: asTimestamp(1733196001000),
    };

    const approvalRecord: CodexPendingApprovalRecord = {
      clueApprovalId,
      userId: asEntityId('user-1'),
      clueSessionId,
      codexThreadId: forkedThreadId,
      codexSessionId,
      codexTurnId,
      codexItemId,
      codexApprovalCallbackId: asCodexApprovalCallbackId('cb-uuid-1'),
      rpcProcessId: asCodexProcessId('proc-user-1'),
      jsonRpcId: 42,
      kind: 'command_execution',
      expiresAt: asTimestamp(1733196300000),
    };

    assert.notEqual(forkedSession.codexThreadId, forkedSession.codexSessionId);
    assert.notEqual(forkedSession.clueSessionId, forkedSession.codexThreadId);
    assert.notEqual(forkedSession.codexThreadId, forkedSession.forkedFromCodexThreadId);
    assert.notEqual(approvalRecord.clueApprovalId, approvalRecord.codexApprovalCallbackId);

    const parsed = codexSessionRecordSchema.safeParse(forkedSession);
    assert.equal(parsed.success, true);
  });

  it('validates pinned v0.173.0 JSONL framing, initialize meta, thread identity, and turn status', () => {
    // Wire omits "jsonrpc": "2.0"
    assert.equal(
      codexJsonRpcEnvelopeSchema.safeParse({
        id: 1,
        method: 'initialize',
        params: { clientInfo: { name: 'clue', version: '0.1.0' } },
      }).success,
      true
    );

    assert.equal(
      codexJsonRpcEnvelopeSchema.safeParse({
        method: 'turn/started',
        params: { threadId: 't-1', turn: { id: 'turn-1' } },
      }).success,
      true
    );

    // Validate all four JSON-RPC message variants.
    for (const validEnvelope of [
      { id: 'request-1', method: 'initialize', params: {} },
      { method: 'turn/started', params: {} },
      { id: 2, result: { ok: true } },
      { id: 3, error: { code: -32600, message: 'Invalid request' } },
    ]) {
      assert.equal(codexJsonRpcEnvelopeSchema.safeParse(validEnvelope).success, true);
    }

    // A message carrying both `id` and `method` is a JSON-RPC request, not an ambiguous
    // envelope: pinned Codex `JSONRPCRequest` requires `id` and `method`, and `params` is
    // optional. This applies to client-originated and server-originated requests alike.
    assert.equal(
      codexJsonRpcEnvelopeSchema.safeParse({ method: 'turn/started', id: 6 }).success,
      true
    );
    assert.equal(
      codexJsonRpcEnvelopeSchema.safeParse({
        id: 'request-2',
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1' },
      }).success,
      true
    );

    // None of the pinned envelope structs uses `deny_unknown_fields`, so additive members
    // are ignored by the server and preserved (never rejected) by CLUE.
    const requestWithAdditiveMembers = codexJsonRpcEnvelopeSchema.parse({
      id: 4,
      method: 'turn/start',
      params: {},
      futureField: 'additive',
    }) as Record<string, unknown>;
    assert.equal(requestWithAdditiveMembers.method, 'turn/start');
    assert.equal(requestWithAdditiveMembers.futureField, 'additive');
    assert.equal(
      codexJsonRpcEnvelopeSchema.safeParse({ id: 5, result: {}, unexpected: true }).success,
      true
    );
    assert.equal(
      codexJsonRpcEnvelopeSchema.safeParse({
        id: 7,
        error: { code: -32600, message: 'Invalid request', extra: true },
      }).success,
      true
    );
    // `id` + `method` is a request even when a `result` member is also present: the pinned
    // untagged enum tries Request before Response.
    assert.equal(
      codexJsonRpcEnvelopeSchema.safeParse({ id: 8, method: 'turn/start', result: {} }).success,
      true
    );
    assert.equal(codexJsonRpcRequestSchema.safeParse({ id: 8, method: 'turn/start' }).success, true);
    assert.equal(codexJsonRpcNotificationSchema.safeParse({ method: 'turn/started' }).success, true);
    assert.equal(codexJsonRpcResponseSchema.safeParse({ id: 9, result: null }).success, true);
    assert.equal(
      codexJsonRpcErrorSchema.safeParse({ id: 10, error: { code: -32001, message: 'Overloaded', data: null } })
        .success,
      true
    );

    // Core members stay strict: a frame that matches no variant is still rejected.
    for (const invalidEnvelope of [
      { id: 6 },
      { result: {} },
      { error: { code: -32600, message: 'Invalid request' } },
      { id: 1.5, result: {} },
      { id: 11, error: { code: -32600 } },
      { id: 12, error: { code: 1.5, message: 'Bad code' } },
      { method: 7 },
      { id: 13, result: undefined },
    ]) {
      assert.equal(
        codexJsonRpcEnvelopeSchema.safeParse(invalidEnvelope).success,
        false,
        `${JSON.stringify(invalidEnvelope)} must be rejected`
      );
    }

    // `result` is required even though it may be any JSON value, including null.
    assert.equal(codexJsonRpcResponseSchema.safeParse({ id: 14 }).success, false);
    assert.equal(codexJsonRpcResponseSchema.safeParse({ id: 14, result: false }).success, true);

    // Request ids are `string | i64`: any string (including empty) or an integer.
    assert.equal(codexJsonRpcRequestSchema.safeParse({ id: '', method: 'initialize' }).success, true);
    assert.equal(codexJsonRpcRequestSchema.safeParse({ id: -1, method: 'initialize' }).success, true);
    assert.equal(codexJsonRpcRequestSchema.safeParse({ id: 1.5, method: 'initialize' }).success, false);
    assert.equal(
      codexJsonRpcRequestSchema.safeParse({
        id: 15,
        method: 'initialize',
        params: null,
        trace: { traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' },
      }).success,
      true
    );

    assert.equal(
      codexInitializeResultMetaSchema.safeParse({
        userAgent: 'codex-app-server/0.173.0',
        codexHome: '/tmp/clue-codex-homes/u1',
        platformFamily: 'unix',
        platformOs: 'linux',
      }).success,
      true
    );
    // The initialize result is tolerated for additive members as well.
    assert.equal(
      codexInitializeResultMetaSchema.safeParse({
        userAgent: 'codex-app-server/0.173.0',
        codexHome: '/tmp/clue-codex-homes/u1',
        platformFamily: 'unix',
        platformOs: 'linux',
        futureField: 'additive',
      }).success,
      true
    );
    assert.equal(
      codexInitializeResultMetaSchema.safeParse({
        userAgent: 'codex-app-server/0.173.0',
        platformFamily: 'unix',
        platformOs: 'linux',
      }).success,
      false,
      'codexHome must stay required'
    );

    // Thread lineage members are nullable and may be omitted; other Thread members are preserved.
    assert.equal(
      codexThreadIdentityWireSchema.safeParse({
        id: 'thread-fork-2',
        sessionId: 'session-root-1',
        forkedFromId: 'thread-root-1',
        parentThreadId: null,
      }).success,
      true
    );
    assert.equal(
      codexThreadIdentityWireSchema.safeParse({ id: 'thread-1', sessionId: 'session-1' }).success,
      true
    );
    assert.equal(
      codexThreadIdentityWireSchema.safeParse({
        id: 'thread-1',
        sessionId: 'session-1',
        forkedFromId: null,
        parentThreadId: null,
      }).success,
      true
    );
    assert.equal(
      codexThreadIdentityWireSchema.safeParse({ id: '', sessionId: 'session-1' }).success,
      false
    );
    const thread = codexThreadIdentityWireSchema.parse({
      id: 'thread-1',
      sessionId: 'session-1',
      preview: 'first message',
    });
    assert.equal(thread.preview, 'first message');

    assert.equal(codexTurnStatusWireSchema.safeParse('inProgress').success, true);
    assert.equal(codexTurnStatusWireSchema.safeParse('in_progress').success, false);

    // Error codes are recorded, not acted upon: the pinned protocol defines no retry semantics.
    assert.deepEqual(CODEX_JSON_RPC_ERROR_CODES, {
      invalidRequest: -32600,
      methodNotFound: -32601,
      invalidParams: -32602,
      internalError: -32603,
      overloaded: -32001,
    });
    assert.equal(
      codexShutdownErrorDataSchema.safeParse({ reason: 'serverShuttingDown' }).success,
      true
    );
    assert.equal(codexShutdownErrorDataSchema.safeParse({ reason: 'turnTransition' }).success, false);
  });

  it('validates the pinned v0.173.0 initialize handshake and never advertises unsupported capabilities', () => {
    assert.equal(codexClientInfoSchema.safeParse({ name: 'clue', version: '0.1.0' }).success, true);
    assert.equal(
      codexClientInfoSchema.safeParse({ name: 'clue', version: '0.1.0', title: null }).success,
      true
    );
    assert.equal(codexClientInfoSchema.safeParse({ name: '', version: '0.1.0' }).success, false);
    assert.equal(codexClientInfoSchema.safeParse({ name: 'clue' }).success, false);

    assert.deepEqual(CLUE_CODEX_HANDSHAKE_CAPABILITIES, {
      experimentalApi: false,
      requestAttestation: false,
    });
    assert.equal(
      codexHandshakeCapabilitiesSchema.safeParse(CLUE_CODEX_HANDSHAKE_CAPABILITIES).success,
      true
    );
    for (const unsupportedCapabilities of [
      { experimentalApi: true, requestAttestation: false },
      { experimentalApi: false, requestAttestation: true },
      { experimentalApi: false, requestAttestation: false, requiredHumanApproval: true },
      { experimentalApi: false, requestAttestation: false, explicitGatewayOauth: true },
      { experimentalApi: false, requestAttestation: false, mcpServerOpenaiFormElicitation: true },
      { experimentalApi: false, requestAttestation: false, extensions: {} },
      { experimentalApi: false, requestAttestation: false, futureCapability: true },
    ]) {
      assert.equal(
        codexHandshakeCapabilitiesSchema.safeParse(unsupportedCapabilities).success,
        false,
        `${JSON.stringify(unsupportedCapabilities)} must not be advertised`
      );
    }

    const clientInfo = { name: 'clue', version: '0.1.0' };
    const parsed = codexInitializeParamsSchema.parse({
      clientInfo,
      capabilities: CLUE_CODEX_HANDSHAKE_CAPABILITIES,
    });
    assert.deepEqual(parsed.capabilities, CLUE_CODEX_HANDSHAKE_CAPABILITIES);
    assert.equal(codexInitializeParamsSchema.safeParse({ clientInfo }).success, true);
    assert.equal(
      codexInitializeParamsSchema.safeParse({ clientInfo, capabilities: null }).success,
      true
    );
    assert.equal(codexInitializeParamsSchema.safeParse({}).success, false);
    assert.equal(
      codexInitializeParamsSchema.safeParse({
        clientInfo,
        capabilities: { experimentalApi: true, requestAttestation: false },
      }).success,
      false
    );
  });

  it('validates pinned v0.173.0 approval payloads and decisions', () => {
    assert.equal(
      codexCommandApprovalParamsWireSchema.safeParse({
        kind: 'command',
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'item-1',
        startedAtMs: 1733196000123,
        approvalId: null,
        environmentId: null,
        command: 'npm test',
        cwd: '/workspace',
      }).success,
      true
    );

    assert.equal(
      codexFileChangeApprovalParamsWireSchema.safeParse({
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'item-2',
        startedAtMs: 1733196000456,
        reason: 'Write output',
      }).success,
      true
    );

    assert.equal(
      codexCommandApprovalParamsWireSchema.safeParse({
        kind: 'unrecognized-kind',
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'item-1',
        startedAtMs: 1733196000123,
        environmentId: null,
      }).success,
      false,
      'Unknown approval kinds must be rejected, never coerced to command'
    );

    // `kind` and `environmentId` carry schema defaults for older servers, so both may be
    // omitted; CLUE applies the same defaults the pinned schema declares.
    const defaulted = codexCommandApprovalParamsWireSchema.parse({
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'item-1',
      startedAtMs: 1733196000123,
    });
    assert.equal(defaulted.kind, 'command');
    assert.equal(defaulted.environmentId, null);

    // Members CLUE does not model yet are preserved, never rejected.
    const withUnmodeledMembers = codexCommandApprovalParamsWireSchema.parse({
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'item-1',
      startedAtMs: 1733196000123,
      proposedExecpolicyAmendment: ['npm', 'test'],
      commandActions: [{ type: 'unknown', command: 'npm test' }],
    });
    assert.deepEqual(withUnmodeledMembers.proposedExecpolicyAmendment, ['npm', 'test']);
    assert.equal(Array.isArray(withUnmodeledMembers.commandActions), true);

    assert.equal(codexCommandApprovalDecisionWireSchema.safeParse('accept').success, true);
    assert.equal(codexCommandApprovalDecisionWireSchema.safeParse('acceptForSession').success, true);
    assert.equal(
      codexCommandApprovalDecisionWireSchema.safeParse({
        acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'test'] },
      }).success,
      true
    );
    assert.equal(
      codexCommandApprovalDecisionWireSchema.safeParse({
        applyNetworkPolicyAmendment: {
          network_policy_amendment: { host: 'registry.npmjs.org', action: 'allow' },
        },
      }).success,
      true
    );
    // The two object variants are closed at the outer level; their nested payload objects
    // are open, exactly as the pinned schema declares.
    assert.deepEqual(
      codexCommandApprovalDecisionWireSchema.parse({
        acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm'], extra: true },
      }),
      { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm'] } }
    );
    for (const invalidDecision of [
      'approve',
      'Accept',
      { acceptWithExecpolicyAmendment: { execpolicy_amendment: 'npm test' } },
      {
        acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm'] },
        extra: true,
      },
      { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'h', action: 'maybe' } } },
      { unknownDecision: true },
    ]) {
      assert.equal(
        codexCommandApprovalDecisionWireSchema.safeParse(invalidDecision).success,
        false,
        `${JSON.stringify(invalidDecision)} must be rejected`
      );
    }
    assert.equal(codexFileChangeApprovalDecisionWireSchema.safeParse('decline').success, true);
    assert.equal(codexFileChangeApprovalDecisionWireSchema.safeParse('cancel').success, true);
    assert.equal(
      codexFileChangeApprovalDecisionWireSchema.safeParse({
        acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'test'] },
      }).success,
      false,
      'File-change approvals only accept the four string decisions'
    );

    assert.deepEqual(
      codexCommandApprovalResponseWireSchema.parse({ decision: 'cancel' }),
      { decision: 'cancel' }
    );
    assert.deepEqual(codexFileChangeApprovalResponseWireSchema.parse({ decision: 'accept' }), {
      decision: 'accept',
    });
    assert.equal(
      codexCommandApprovalResponseWireSchema.safeParse({ decision: 'approve' }).success,
      false
    );
    assert.equal(codexFileChangeApprovalResponseWireSchema.safeParse({}).success, false);
  });

  it('routes humanCommand approvals only to capable clients and validates decisions per kind', () => {
    assert.deepEqual(CODEX_HUMAN_COMMAND_REQUIRED_CAPABILITIES, [
      'experimentalApi',
      'requiredHumanApproval',
    ]);

    const capable = { experimentalApi: true, requiredHumanApproval: true };
    assert.equal(isCodexCommandApprovalKindSupported('humanCommand', capable), true);
    assert.equal(
      isCodexCommandApprovalKindSupported('humanCommand', { experimentalApi: true }),
      false
    );
    assert.equal(
      isCodexCommandApprovalKindSupported('humanCommand', {
        experimentalApi: false,
        requiredHumanApproval: true,
      }),
      false
    );
    // CLUE advertises neither capability, so the pinned server must never route a
    // humanCommand approval to it.
    assert.equal(
      isCodexCommandApprovalKindSupported('humanCommand', CLUE_CODEX_HANDSHAKE_CAPABILITIES),
      false
    );
    for (const kind of ['command', 'writeStdin'] as const) {
      assert.equal(isCodexCommandApprovalKindSupported(kind, CLUE_CODEX_HANDSHAKE_CAPABILITIES), true);
      assert.equal(isCodexCommandApprovalKindSupported(kind, capable), true);
    }

    const humanDecision = codexCommandApprovalDecisionSchemaForKind('humanCommand');
    for (const decision of ['accept', 'decline', 'cancel']) {
      assert.equal(humanDecision.safeParse(decision).success, true);
    }
    for (const decision of [
      'acceptForSession',
      { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'test'] } },
      { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'h', action: 'allow' } } },
    ]) {
      assert.equal(
        humanDecision.safeParse(decision).success,
        false,
        `${JSON.stringify(decision)} is not a humanCommand decision`
      );
    }
    assert.deepEqual(codexHumanCommandApprovalDecisionWireSchema.options, [
      'accept',
      'decline',
      'cancel',
    ]);
    assert.equal(codexCommandApprovalDecisionSchemaForKind('command').safeParse('acceptForSession').success, true);
    assert.equal(codexCommandApprovalDecisionSchemaForKind('writeStdin').safeParse('acceptForSession').success, false);

    const unsupported = validateCodexCommandApprovalDecision('humanCommand', 'accept');
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.ok === false && unsupported.reason, 'unsupported_approval_kind');
    assert.equal(
      unsupported.ok === false && unsupported.issues.length > 0,
      true,
      'an unsupported kind must explain which capabilities are missing'
    );

    assert.deepEqual(validateCodexCommandApprovalDecision('command', 'accept'), {
      ok: true,
      response: { decision: 'accept' },
    });
    assert.deepEqual(validateCodexCommandApprovalDecision('writeStdin', 'cancel'), {
      ok: true,
      response: { decision: 'cancel' },
    });
    const invalid = validateCodexCommandApprovalDecision('command', 'approve');
    assert.equal(invalid.ok, false);
    assert.equal(invalid.ok === false && invalid.reason, 'invalid_decision_for_kind');

    // A capable client is still limited to the humanCommand decision set.
    assert.deepEqual(validateCodexCommandApprovalDecision('humanCommand', 'decline', capable), {
      ok: true,
      response: { decision: 'decline' },
    });
    const invalidForHuman = validateCodexCommandApprovalDecision(
      'humanCommand',
      'acceptForSession',
      capable
    );
    assert.equal(invalidForHuman.ok, false);
    assert.equal(
      invalidForHuman.ok === false && invalidForHuman.reason,
      'invalid_decision_for_kind'
    );
  });

  it('validates complete decisions by kind and against the request through the public guard', () => {
    const capable = { experimentalApi: true, requiredHumanApproval: true };
    const exec = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'test'] } };
    const network = { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'example.com', action: 'allow' } } };
    const networkDeny = { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'example.com', action: 'deny' } } };
    const decisions = ['accept', 'acceptForSession', exec, network, networkDeny, 'decline', 'cancel'];
    for (const decision of decisions) {
      assert.deepEqual(validateCodexCommandApprovalDecision('command', decision), {
        ok: true, response: { decision },
      });
    }
    for (const kind of ['writeStdin', 'humanCommand'] as const) {
      const valid = kind === 'writeStdin' ? ['accept', 'cancel'] : ['accept', 'decline', 'cancel'];
      for (const decision of decisions) {
        const result = validateCodexCommandApprovalDecision(kind, decision, capable);
        assert.equal(result.ok, valid.includes(decision as string), `${kind}: ${JSON.stringify(decision)}`);
        if (!result.ok) assert.equal(result.reason, 'invalid_decision_for_kind');
      }
    }
    for (const kind of ['command', 'writeStdin', 'humanCommand'] as const) {
      for (const invalid of [undefined, null, '', 'approve', 1, {}, { decision: 'accept' },
        { acceptWithExecpolicyAmendment: { execpolicy_amendment: 'npm' } },
        { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'h', action: 'invalid' } } }]) {
        const result = validateCodexCommandApprovalDecision(kind, invalid, capable);
        assert.equal(result.ok, false, `${kind}: ${JSON.stringify(invalid)}`);
        if (!result.ok) assert.equal(result.reason, 'invalid_decision_for_kind');
      }
    }

    for (const decision of decisions) {
      assert.equal(validateCodexCommandApprovalDecision('command', decision, capable, { availableDecisions: [decision] }).ok, true);
    }
    const params = codexCommandApprovalParamsWireSchema.parse({
      threadId: 'thread', turnId: 'turn', itemId: 'item', startedAtMs: 1,
      availableDecisions: ['accept', exec, network, 'cancel'],
    });
    for (const decision of ['accept', exec, network, 'cancel']) {
      assert.equal(validateCodexCommandApprovalDecision(params.kind, decision, capable, params).ok, true);
    }
    for (const decision of ['acceptForSession', 'decline',
      { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'install'] } },
      { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'example.com', action: 'deny' } } }]) {
      const result = validateCodexCommandApprovalDecision(params.kind, decision, capable, params);
      assert.equal(result.ok, false, `not offered: ${JSON.stringify(decision)}`);
      if (!result.ok) assert.equal(result.reason, 'invalid_decision_for_kind');
    }
    // Object keys are unordered and open nested payloads are normalized before comparison.
    assert.equal(validateCodexCommandApprovalDecision('command', {
      applyNetworkPolicyAmendment: { network_policy_amendment: { action: 'allow', host: 'example.com', extra: true } },
    }, capable, params).ok, true);
    for (const kind of ['command', 'writeStdin', 'humanCommand'] as const) {
      for (const availableDecisions of [[], 'accept', {}, [null], ['accept', 'unknown'], [exec, { unknown: true }]]) {
        assert.equal(validateCodexCommandApprovalDecision(kind, 'accept', capable, { kind, availableDecisions }).ok, false);
      }
      for (const availableDecisions of [undefined, null]) {
        assert.equal(validateCodexCommandApprovalDecision(kind, 'accept', capable, { kind, availableDecisions }).ok, true);
      }
      assert.equal(validateCodexCommandApprovalDecision(kind, 'accept', capable, { kind, availableDecisions: ['cancel'] }).ok, false);
    }
    // An offered value cannot expand the kind's own allowed set.
    assert.equal(validateCodexCommandApprovalDecision('writeStdin', 'decline', capable, { availableDecisions: ['decline'] }).ok, false);
    assert.equal(validateCodexCommandApprovalDecision('humanCommand', exec, capable, { availableDecisions: [exec] }).ok, false);

    // The public guard must bind the supplied params to the kind argument.
    assert.equal(
      validateCodexCommandApprovalDecision('command', 'acceptForSession', capable, {
        kind: 'writeStdin',
        availableDecisions: ['acceptForSession'],
      }).ok,
      false,
      'a writeStdin request cannot be validated using the broader command decision set'
    );
    assert.equal(
      validateCodexCommandApprovalDecision('writeStdin', 'accept', capable, {
        kind: 'command',
        availableDecisions: ['accept'],
      }).ok,
      false,
      'a command request cannot be validated using the writeStdin decision set'
    );
    assert.equal(
      validateCodexCommandApprovalDecision('command', 'accept', capable, {}).ok,
      true,
      'an omitted request kind defaults to command'
    );
    for (const invalidRequestKind of ['unknown', null, 1, {}]) {
      assert.equal(
        validateCodexCommandApprovalDecision('command', 'accept', capable, {
          kind: invalidRequestKind,
        }).ok,
        false,
        `invalid request kind fails closed: ${JSON.stringify(invalidRequestKind)}`
      );
    }
    assert.equal(validateCodexCommandApprovalDecision('unknown' as 'command', 'accept', capable).ok, false);
  });

  it('accepts exactly the pinned v0.173.0 command-approval kinds', () => {
    // CommandExecutionApprovalKind in Codex 0.173.0 is a closed three-value enum.
    assert.deepEqual(codexCommandApprovalKindWireSchema.options, [
      'command',
      'humanCommand',
      'writeStdin',
    ]);

    const baseParams = {
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'item-1',
      startedAtMs: 1733196000123,
      environmentId: null,
    };

    // All three protocol-defined kinds are valid command-approval requests.
    assert.equal(
      codexCommandApprovalParamsWireSchema.safeParse({
        ...baseParams,
        kind: 'command',
        command: 'npm test',
        cwd: '/workspace',
      }).success,
      true
    );
    assert.equal(
      codexCommandApprovalParamsWireSchema.safeParse({
        ...baseParams,
        kind: 'humanCommand',
        reason: 'Managed checkpoint requiring a fresh human decision',
      }).success,
      true
    );
    // Stdin approvals carry their own callback approvalId and no new command.
    assert.equal(
      codexCommandApprovalParamsWireSchema.safeParse({
        ...baseParams,
        kind: 'writeStdin',
        approvalId: 'cb-uuid-1',
      }).success,
      true
    );

    // "mcpElicitation" is not a command-approval kind: MCP elicitations are the
    // separate server-originated method `mcpServer/elicitation/request`.
    assert.equal(
      codexCommandApprovalParamsWireSchema.safeParse({ ...baseParams, kind: 'mcpElicitation' })
        .success,
      false,
      'mcpElicitation must not be accepted as a command-approval kind'
    );
    // Stdin approvals use "writeStdin"; the bare "stdin" token is not a kind.
    assert.equal(
      codexCommandApprovalParamsWireSchema.safeParse({ ...baseParams, kind: 'stdin' }).success,
      false,
      'stdin must not be accepted as a command-approval kind'
    );

    // Unknown, mis-cased, and non-string kinds are rejected, never coerced.
    for (const invalidKind of [
      'unrecognized-kind',
      'Command',
      'HumanCommand',
      'write_stdin',
      'writestdin',
      'write-stdin',
      '',
      1,
      null,
      false,
    ]) {
      assert.equal(
        codexCommandApprovalParamsWireSchema.safeParse({ ...baseParams, kind: invalidKind }).success,
        false,
        `kind ${String(invalidKind)} must be rejected`
      );
    }

    // An absent kind is the one case that is defaulted, exactly as the pinned schema does.
    assert.equal(
      codexCommandApprovalParamsWireSchema.parse(baseParams).kind,
      'command',
      'an omitted kind defaults to command'
    );

    // The rest of the params contract is unchanged: invalid payloads stay invalid.
    for (const invalidParams of [
      { ...baseParams, kind: 'command', threadId: '' },
      { ...baseParams, kind: 'command', turnId: '' },
      { ...baseParams, kind: 'command', itemId: '' },
      { ...baseParams, kind: 'command', startedAtMs: 1733196000123.5 },
      { ...baseParams, kind: 'command', environmentId: 7 },
      { ...baseParams, kind: 'command', approvalId: 7 },
      { ...baseParams, kind: 'command', command: 7 },
    ]) {
      assert.equal(
        codexCommandApprovalParamsWireSchema.safeParse(invalidParams).success,
        false
      );
    }
  });

  it('keeps CLUE approval categories distinct from Codex command-approval wire kinds', () => {
    // @clue/shared categories identify which server-originated request is pending; the
    // Codex command-approval `kind` is a backend-internal wire detail and must not leak
    // into, or be derivable from, the shared contract.
    assert.deepEqual(agentApprovalKindSchema.options, [
      'command_execution',
      'file_change',
      'permissions',
      'user_input',
    ]);
    for (const wireKind of codexCommandApprovalKindWireSchema.options) {
      assert.equal(agentApprovalKindSchema.safeParse(wireKind).success, false);
    }
    for (const category of agentApprovalKindSchema.options) {
      assert.equal(codexCommandApprovalKindWireSchema.safeParse(category).success, false);
    }
  });

  it('validates all four provider-to-Codex compatibility classifications and enforces responses wireApi', () => {
    const direct = providerCodexCompatibilitySchema.safeParse({
      provider: { providerId: 'openai', displayName: 'OpenAI' },
      model: { modelId: 'gpt-5', displayName: 'GPT-5' },
      tier: 'directly_codex_compatible',
      codexUsable: true,
      verified: true,
      configRequirements: {
        codexProviderType: 'openai',
        wireApi: 'responses',
        envKeyName: 'OPENAI_API_KEY',
        requiresOpenaiAuth: true,
      },
      verificationNote: 'Native Codex 0.173.0 Responses API support.',
    });
    assert.equal(direct.success, true);

    const gateway = providerCodexCompatibilitySchema.safeParse({
      provider: { providerId: 'custom-proxy', displayName: 'Validated Gateway' },
      model: { modelId: 'model-a' },
      tier: 'verified_gateway_compatible',
      codexUsable: true,
      verified: true,
      gatewaySubsystemId: 'responses-gateway-v1',
      configRequirements: {
        codexProviderType: 'customGateway',
        wireApi: 'responses',
        baseUrlEnvOrValue: 'CLUE_GATEWAY_URL',
        envKeyName: 'CLUE_GATEWAY_API_KEY',
        requiresOpenaiAuth: false,
      },
      verificationNote: 'Bridged via separately verified Responses API gateway.',
    });
    assert.equal(gateway.success, true);

    const clueOnly = providerCodexCompatibilitySchema.safeParse({
      provider: { providerId: 'google', displayName: 'Google Gemini' },
      model: { modelId: 'gemini-2.5-pro' },
      tier: 'clue_connectable_only',
      codexUsable: false,
      verified: false,
      reason: 'Gemini Developer API protocol is unverified against Codex responses wire_api.',
    });
    assert.equal(clueOnly.success, true);

    const incompatible = providerCodexCompatibilitySchema.safeParse({
      provider: { providerId: 'nvidia', displayName: 'NVIDIA NIM' },
      model: { modelId: 'llama-3.3-70b-instruct' },
      tier: 'not_codex_usable',
      codexUsable: false,
      verified: false,
      reason: 'Chat Completions endpoints are unsupported by Codex 0.173.0 WireApi ("responses" only).',
    });
    assert.equal(incompatible.success, true);

    // Reject claiming direct Codex compatibility with legacy "chat" wire_api
    const invalidLegacyChat = providerCodexCompatibilitySchema.safeParse({
      provider: { providerId: 'nvidia', displayName: 'NVIDIA NIM' },
      model: { modelId: 'llama-3.3-70b-instruct' },
      tier: 'directly_codex_compatible',
      codexUsable: true,
      verified: true,
      configRequirements: {
        codexProviderType: 'customGateway',
        wireApi: 'chat',
        envKeyName: 'NVIDIA_API_KEY',
        requiresOpenaiAuth: false,
      },
      verificationNote: 'Invalid claim',
    });
    assert.equal(invalidLegacyChat.success, false);

    // Reject gateway compatibility without specifying gatewaySubsystemId
    const invalidGatewayMissingSubsystem = providerCodexCompatibilitySchema.safeParse({
      provider: { providerId: 'google', displayName: 'Google' },
      model: { modelId: 'gemini-2.5-pro' },
      tier: 'verified_gateway_compatible',
      codexUsable: true,
      verified: true,
      configRequirements: {
        codexProviderType: 'customGateway',
        wireApi: 'responses',
        requiresOpenaiAuth: false,
      },
      verificationNote: 'Missing gateway subsystem ID',
    });
    assert.equal(invalidGatewayMissingSubsystem.success, false);
  });
});
