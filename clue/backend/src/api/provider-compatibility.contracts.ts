/**
 * Backend-internal Provider-to-Codex compatibility contracts.
 *
 * Verified against Codex 0.173.0 (`codex-rs/core/config.schema.json` & `v2/ProviderSettings.ts`):
 * - `WireApi` in Codex 0.173.0 supports ONLY `"responses"` (`/v1/responses`); `"chat"` is absent.
 * - Built-in Codex provider types: `openai`, `customGateway`, `bedrock`, `gcp`.
 * - Non-OpenAI providers (e.g. Google Gemini API, Vertex AI, NVIDIA NIM) are NOT assumed
 *   interchangeable and MUST declare verified compatibility status + config requirements.
 */

import { z } from 'zod';
import type { AgentProviderCompatibilityTier } from '@clue/shared';

/** Verified WireApi enum supported by Codex 0.173.0 */
export type CodexWireApi = 'responses';
export const codexWireApiSchema = z.literal('responses');

export type CodexProviderSettingType = 'openai' | 'customGateway' | 'bedrock' | 'gcp';
export const codexProviderSettingTypeSchema = z.enum([
  'openai',
  'customGateway',
  'bedrock',
  'gcp',
]);

export interface ProviderIdentity {
  readonly providerId: string;
  readonly displayName: string;
}

export interface ModelIdentity {
  readonly modelId: string;
  readonly displayName?: string | undefined;
}

export interface CodexProviderConfigRequirements {
  readonly codexProviderType: CodexProviderSettingType;
  readonly wireApi: CodexWireApi;
  readonly baseUrlEnvOrValue?: string | undefined;
  readonly envKeyName?: string | undefined;
  readonly requiresOpenaiAuth: boolean;
  readonly requiredHeadersEnv?: Readonly<Record<string, string>> | undefined;
}

export const codexProviderConfigRequirementsSchema = z
  .object({
    codexProviderType: codexProviderSettingTypeSchema,
    wireApi: codexWireApiSchema,
    baseUrlEnvOrValue: z.string().min(1).optional(),
    envKeyName: z.string().min(1).optional(),
    requiresOpenaiAuth: z.boolean(),
    requiredHeadersEnv: z.record(z.string().min(1)).optional(),
  })
  .strict();

export type ProviderCodexCompatibilityDescriptor =
  | {
      readonly provider: ProviderIdentity;
      readonly model: ModelIdentity;
      readonly tier: Extract<AgentProviderCompatibilityTier, 'directly_codex_compatible'>;
      readonly codexUsable: true;
      readonly verified: true;
      readonly configRequirements: CodexProviderConfigRequirements;
      readonly verificationNote: string;
    }
  | {
      readonly provider: ProviderIdentity;
      readonly model: ModelIdentity;
      readonly tier: Extract<AgentProviderCompatibilityTier, 'verified_gateway_compatible'>;
      readonly codexUsable: true;
      readonly verified: true;
      readonly gatewaySubsystemId: string;
      readonly configRequirements: CodexProviderConfigRequirements;
      readonly verificationNote: string;
    }
  | {
      readonly provider: ProviderIdentity;
      readonly model: ModelIdentity;
      readonly tier: Extract<AgentProviderCompatibilityTier, 'clue_connectable_only'>;
      readonly codexUsable: false;
      readonly verified: boolean;
      readonly reason: string;
    }
  | {
      readonly provider: ProviderIdentity;
      readonly model: ModelIdentity;
      readonly tier: Extract<AgentProviderCompatibilityTier, 'not_codex_usable'>;
      readonly codexUsable: false;
      readonly verified: boolean;
      readonly reason: string;
    };

const providerIdentitySchema = z
  .object({
    providerId: z.string().min(1),
    displayName: z.string().min(1),
  })
  .strict();

const modelIdentitySchema = z
  .object({
    modelId: z.string().min(1),
    displayName: z.string().min(1).optional(),
  })
  .strict();

export const providerCodexCompatibilitySchema = z.discriminatedUnion('tier', [
  z
    .object({
      provider: providerIdentitySchema,
      model: modelIdentitySchema,
      tier: z.literal('directly_codex_compatible'),
      codexUsable: z.literal(true),
      verified: z.literal(true),
      configRequirements: codexProviderConfigRequirementsSchema,
      verificationNote: z.string().min(1),
    })
    .strict(),
  z
    .object({
      provider: providerIdentitySchema,
      model: modelIdentitySchema,
      tier: z.literal('verified_gateway_compatible'),
      codexUsable: z.literal(true),
      verified: z.literal(true),
      gatewaySubsystemId: z.string().min(1),
      configRequirements: codexProviderConfigRequirementsSchema,
      verificationNote: z.string().min(1),
    })
    .strict(),
  z
    .object({
      provider: providerIdentitySchema,
      model: modelIdentitySchema,
      tier: z.literal('clue_connectable_only'),
      codexUsable: z.literal(false),
      verified: z.boolean(),
      reason: z.string().min(1),
    })
    .strict(),
  z
    .object({
      provider: providerIdentitySchema,
      model: modelIdentitySchema,
      tier: z.literal('not_codex_usable'),
      codexUsable: z.literal(false),
      verified: z.boolean(),
      reason: z.string().min(1),
    })
    .strict(),
]);
