import { z } from 'zod';

/** Omitted capability means unknown, not supported. A boolean must be verified by the provider. */
export const modelCapabilitiesSchema = z.object({
  textGeneration: z.boolean().optional(),
  vision: z.boolean().optional(),
  toolCalling: z.boolean().optional(),
  streaming: z.boolean().optional(),
  reasoning: z.boolean().optional(),
}).strict();
export type ModelCapabilities = Readonly<z.infer<typeof modelCapabilitiesSchema>>;

export const providerModelSchema = z.object({
  id: z.string().trim().min(1),
  providerId: z.string().trim().min(1),
  name: z.string().trim().min(1),
  description: z.string().trim().min(1).optional(),
  capabilities: modelCapabilitiesSchema,
  limits: z.object({
    contextWindow: z.number().int().positive().safe().optional(),
    maxOutputTokens: z.number().int().positive().safe().optional(),
  }).strict().optional(),
}).strict();
export type ProviderModel = z.infer<typeof providerModelSchema>;

/** Public reference only: no asset bytes or server filesystem path. */
export type ProviderLogo =
  | { readonly type: 'url'; readonly value: string }
  | { readonly type: 'asset'; readonly value: string };

export interface ProviderAuthentication {
  readonly type: 'none' | 'apiKey' | 'oauth2' | 'custom';
  readonly description?: string | undefined;
}

/** Serializable descriptive data, distinct from a provider instance and its secret config. */
export interface ProviderMetadata {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string | undefined;
  readonly logo?: ProviderLogo | undefined;
  readonly capabilities: ModelCapabilities;
  readonly authentication: ProviderAuthentication;
}
