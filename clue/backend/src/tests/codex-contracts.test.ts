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
  codexJsonRpcEnvelopeSchema,
  codexTurnStatusWireSchema,
  codexThreadIdentityWireSchema,
  codexCommandApprovalDecisionWireSchema,
  codexFileChangeApprovalDecisionWireSchema,
  codexCommandApprovalKindWireSchema,
  codexCommandApprovalParamsWireSchema,
  codexFileChangeApprovalParamsWireSchema,
  codexInitializeResultMetaSchema,
  codexShutdownErrorDataSchema,
  codexSessionRecordSchema,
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

    const gitignore = readFileSync(resolve(backendRoot, '..', '.gitignore'), 'utf8');
    assert.equal(gitignore.includes('backend/protocol/codex/'), true);
    assert.equal(existsSync(resolve(backendRoot, 'src/api/codex-protocol.contracts.ts')), true);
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

    // Reject envelopes that mix message variants or carry unknown fields.
    for (const invalidEnvelope of [
      { id: 4, method: 'turn/start', result: {} },
      { id: 5, result: {}, unexpected: true },
      { id: 7, error: { code: -32600, message: 'Invalid request', extra: true } },
    ]) {
      assert.equal(codexJsonRpcEnvelopeSchema.safeParse(invalidEnvelope).success, false);
    }

    assert.equal(
      codexInitializeResultMetaSchema.safeParse({
        userAgent: 'codex-app-server/0.173.0',
        codexHome: '/tmp/clue-codex-homes/u1',
        platformFamily: 'unix',
        platformOs: 'linux',
      }).success,
      true
    );

    assert.equal(
      codexThreadIdentityWireSchema.safeParse({
        id: 'thread-fork-2',
        sessionId: 'session-root-1',
        forkedFromId: 'thread-root-1',
        parentThreadId: null,
      }).success,
      true
    );

    assert.equal(codexTurnStatusWireSchema.safeParse('inProgress').success, true);
    assert.equal(codexTurnStatusWireSchema.safeParse('in_progress').success, false);
    assert.equal(
      codexShutdownErrorDataSchema.safeParse({ reason: 'serverShuttingDown' }).success,
      true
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

    assert.equal(codexCommandApprovalDecisionWireSchema.safeParse('accept').success, true);
    assert.equal(
      codexCommandApprovalDecisionWireSchema.safeParse({
        acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'test'] },
      }).success,
      true
    );
    assert.equal(codexFileChangeApprovalDecisionWireSchema.safeParse('decline').success, true);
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
      undefined,
    ]) {
      assert.equal(
        codexCommandApprovalParamsWireSchema.safeParse({ ...baseParams, kind: invalidKind }).success,
        false,
        `kind ${String(invalidKind)} must be rejected`
      );
    }

    // The rest of the params contract is unchanged: invalid payloads stay invalid.
    for (const invalidParams of [
      { ...baseParams, kind: 'command', threadId: '' },
      { ...baseParams, kind: 'command', turnId: '' },
      { ...baseParams, kind: 'command', itemId: '' },
      { ...baseParams, kind: 'command', startedAtMs: 1733196000123.5 },
      { ...baseParams, kind: 'command', environmentId: undefined },
      { ...baseParams, kind: 'command', approvalId: 7 },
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
