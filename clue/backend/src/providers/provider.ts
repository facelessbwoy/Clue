import type { ILogger } from '../core/logging/logger.js';
import type { ProviderMetadata, ProviderModel } from './types.js';

/** Provider-specific configuration remains backend-only and must never be put in metadata/logs. */
export type ProviderConfiguration = Readonly<Record<string, unknown>>;
export type ProviderConfigurationValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly issues: readonly { readonly path: string; readonly message: string }[] };

export interface ProviderContext {
  readonly logger: ILogger;
}

/** A provider implementation: no request format, API vendor, or orchestration assumptions. */
export interface IProvider {
  readonly metadata: ProviderMetadata;
  validateConfig(config: ProviderConfiguration): ProviderConfigurationValidation;
  initialize(config: ProviderConfiguration, context: ProviderContext): Promise<void>;
  dispose(): Promise<void>;
  listModels(): Promise<readonly ProviderModel[]>;
  getModel(modelId: string): Promise<ProviderModel | undefined>;
}

/** Contracts only; lifecycle, persistence and directory discovery are deferred. */
export interface ProviderRegistry {
  register(provider: IProvider): Promise<void>;
  get(id: string): IProvider | undefined;
  list(): readonly ProviderMetadata[];
  unregister(id: string): Promise<void>;
}

export interface ProviderLoader {
  load(providerDirectory: string): Promise<IProvider>;
}
