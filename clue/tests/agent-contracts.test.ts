/**
 * Tests for Phase 5 Step 1 Public Agent Contracts, Schemas, Serialization Safety, and Package Exports.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  agentSessionSummarySchema,
  agentApprovalSummarySchema,
  submitApprovalDecisionRequestSchema,
  submitTurnRequestSchema,
  interruptTurnRequestSchema,
  agentStreamEventEnvelopeSchema,
  providerModelReferenceSchema,
  approvalDecisionSchema,
  RESTRICTED_PUBLIC_CONTRACT_KEYS,
} from '../shared/dist/index.js';
import * as sharedNamespace from '../shared/dist/index.js';

describe('Public Shared Agent Contracts & Schemas', () => {
  describe('Session Summary & Provider/Model Reference Validation', () => {
    it('accepts a valid AgentSessionSummary with compatible model reference', () => {
      const valid = {
        sessionId: 'sess-001',
        title: 'Inspect codebase',
        status: 'idle',
        modelRef: {
          providerId: 'openai',
          modelId: 'gpt-5',
          displayName: 'GPT-5',
          compatibilityTier: 'directly_codex_compatible',
        },
        createdAt: 1733196000000,
        updatedAt: 1733196005000,
      };

      const parsed = agentSessionSummarySchema.safeParse(valid);
      assert.equal(parsed.success, true);
    });

    it('rejects missing required fields and invalid session status', () => {
      const invalid = {
        sessionId: '',
        status: 'homemade_planning',
        createdAt: -10,
      };

      const parsed = agentSessionSummarySchema.safeParse(invalid);
      assert.equal(parsed.success, false);
    });

    it('rejects invalid compatibility tier on ProviderModelReference', () => {
      const parsed = providerModelReferenceSchema.safeParse({
        providerId: 'google',
        modelId: 'gemini-2.5-pro',
        compatibilityTier: 'assumed_compatible',
      });
      assert.equal(parsed.success, false);
    });
  });

  describe('Turn Submission & Interruption Validation', () => {
    it('accepts valid SubmitTurnRequest and InterruptTurnRequest', () => {
      const submit = submitTurnRequestSchema.safeParse({
        sessionId: 'sess-001',
        prompt: 'Run unit tests',
        correlationId: 'corr-abc',
      });
      assert.equal(submit.success, true);

      const interrupt = interruptTurnRequestSchema.safeParse({
        sessionId: 'sess-001',
        turnId: 'turn-001',
        reason: 'User cancelled',
      });
      assert.equal(interrupt.success, true);
    });

    it('rejects blank prompts and missing turnId on interruption', () => {
      const blankPrompt = submitTurnRequestSchema.safeParse({
        sessionId: 'sess-001',
        prompt: '   ',
      });
      assert.equal(blankPrompt.success, false);

      const missingTurnId = interruptTurnRequestSchema.safeParse({
        sessionId: 'sess-001',
      });
      assert.equal(missingTurnId.success, false);
    });
  });

  describe('Approval Summary & Decision Validation', () => {
    it('validates all allowed CLUE approval decisions', () => {
      for (const decision of ['accept', 'accept_for_session', 'decline', 'cancel']) {
        assert.equal(approvalDecisionSchema.safeParse(decision).success, true);
      }
      assert.equal(approvalDecisionSchema.safeParse('approve_forever_unsafe').success, false);
      assert.equal(approvalDecisionSchema.safeParse(true).success, false);
    });

    it('accepts valid AgentApprovalSummary and SubmitApprovalDecisionRequest', () => {
      const approvalId = '123e4567-e89b-12d3-a456-426614174000';
      const summary = agentApprovalSummarySchema.safeParse({
        approvalId,
        sessionId: 'sess-001',
        turnId: 'turn-001',
        itemId: 'item-cmd-1',
        kind: 'command_execution',
        summary: 'Run npm test',
        command: 'npm test',
        allowedDecisions: ['accept', 'decline', 'cancel'],
        createdAt: 1733196000000,
      });
      assert.equal(summary.success, true);

      const submit = submitApprovalDecisionRequestSchema.safeParse({
        sessionId: 'sess-001',
        approvalId,
        decision: 'accept',
      });
      assert.equal(submit.success, true);
    });

    it('rejects non-UUID approvalId and empty allowedDecisions', () => {
      const badSummary = agentApprovalSummarySchema.safeParse({
        approvalId: 'not-a-uuid',
        sessionId: 'sess-001',
        turnId: 'turn-001',
        itemId: 'item-1',
        kind: 'file_change',
        summary: 'Edit file',
        allowedDecisions: [],
        createdAt: 1733196000000,
      });
      assert.equal(badSummary.success, false);
    });
  });

  describe('Stream Event Envelope & Serialization Safety', () => {
    it('accepts valid AgentStreamEventEnvelope', () => {
      const validEnvelope = {
        id: '223e4567-e89b-12d3-a456-426614174000',
        sessionId: 'sess-001',
        sequence: 1,
        timestamp: 1733196000500,
        correlationId: 'corr-1',
        payload: {
          sessionId: 'sess-001',
          turnId: 'turn-001',
          itemId: 'item-1',
          itemKind: 'agent_message',
          eventType: 'item.delta',
          deltaText: 'Hello',
        },
      };

      const parsed = agentStreamEventEnvelopeSchema.safeParse(validEnvelope);
      assert.equal(parsed.success, true);
    });

    it('rejects top-level backend-only keys via strict schema validation', () => {
      const leakedSession = agentSessionSummarySchema.safeParse({
        sessionId: 'sess-001',
        status: 'idle',
        createdAt: 1733196000000,
        updatedAt: 1733196000000,
        codexThreadId: '01950000-0000-7000-8000-000000000001',
      });
      assert.equal(leakedSession.success, false);

      const leakedEnvelope = agentStreamEventEnvelopeSchema.safeParse({
        id: '223e4567-e89b-12d3-a456-426614174000',
        sessionId: 'sess-001',
        timestamp: 1733196000500,
        codexHome: '/var/clue/codex-homes/u1',
        payload: {
          sessionId: 'sess-001',
          eventType: 'turn.started',
        },
      });
      assert.equal(leakedEnvelope.success, false);
    });

    it('exposes restricted keys as an immutable list', () => {
      assert.equal(Object.isFrozen(RESTRICTED_PUBLIC_CONTRACT_KEYS), true);
      assert.equal(Array.isArray(RESTRICTED_PUBLIC_CONTRACT_KEYS), true);
      assert.equal('clear' in RESTRICTED_PUBLIC_CONTRACT_KEYS, false);
    });

    it('rejects nested restricted secrets and Codex IDs inside event payload.data', () => {
      for (const forbiddenKey of [
        'codexThreadId',
        'codexSessionId',
        'codexTurnId',
        'codexHome',
        'apiKey',
        'bearerToken',
        'workspaceRoot',
        'jsonRpcId',
      ]) {
        assert.equal(RESTRICTED_PUBLIC_CONTRACT_KEYS.includes(forbiddenKey), true);

        const parsed = agentStreamEventEnvelopeSchema.safeParse({
          id: '223e4567-e89b-12d3-a456-426614174000',
          sessionId: 'sess-001',
          timestamp: 1733196000500,
          payload: {
            sessionId: 'sess-001',
            eventType: 'item.completed',
            data: {
              nested: {
                [forbiddenKey]: 'sensitive-or-backend-value',
              },
            },
          },
        });
        assert.equal(
          parsed.success,
          false,
          `Restricted key "${forbiddenKey}" must be rejected in public event payload.data`
        );
      }
    });

    it('verifies @clue/shared exports do not expose backend-internal Codex contracts', () => {
      const exportedKeys = Object.keys(sharedNamespace);
      assert.equal(exportedKeys.includes('PINNED_CODEX_CLI_VERSION'), false);
      assert.equal(exportedKeys.includes('codexJsonRpcEnvelopeSchema'), false);
      assert.equal(exportedKeys.includes('providerCodexCompatibilitySchema'), false);
    });
  });
});
