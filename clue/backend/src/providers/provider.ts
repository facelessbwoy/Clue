import type { ILogger } from '../core/logging/logger.js';
import type { ProviderMetadata, ProviderModel, ProviderChatRequest, ProviderChatResponse, ProviderChatStreamEvent } from './types.js';

/** Provider-specific configuration remains backend-only and must never be put in metadata/logs. */
export type ProviderConfiguration = Readonly<Record<string, unknown>>;
export type ProviderConfigurationValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason?: 'missing_credentials' | undefined; readonly issues: readonly { readonly path: string; readonly message: string }[] };

export interface ProviderContext {
  readonly logger: ILogger;
}

/** Optional caller-supplied tracing context; only UUID correlation IDs are serialized. */
export interface ProviderOperationContext { readonly correlationId?: string | undefined; readonly refresh?: boolean | undefined; }

/** A provider implementation: no request format, API vendor, or orchestration assumptions. */
export interface IProvider {
  readonly metadata: ProviderMetadata;
  /** Optional backend-only OpenAI Responses adapter used by Codex through a local gateway. */
  codexResponses?(request: unknown, signal?: AbortSignal): Promise<Record<string, unknown>>;
  validateConfig(config: ProviderConfiguration): ProviderConfigurationValidation;
  initialize(config: ProviderConfiguration, context: ProviderContext): Promise<void>;
  dispose(): Promise<void>;
  listModels(context?: ProviderOperationContext): Promise<readonly ProviderModel[]>;
  getModel(modelId: string, context?: ProviderOperationContext): Promise<ProviderModel | undefined>;
  completeChat?(request: ProviderChatRequest, context?: ProviderOperationContext): Promise<ProviderChatResponse>;
  streamChat?(request: ProviderChatRequest, context?: ProviderOperationContext): AsyncIterable<ProviderChatStreamEvent>;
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

/** Each provider entry exports these functions; adapters live in helpers/errors.js. */
export interface ProviderModule {
  createProvider(metadata: ProviderMetadata): IProvider | Promise<IProvider>;
  resolveConfig(environment: Readonly<NodeJS.ProcessEnv>): ProviderConfiguration | Promise<ProviderConfiguration>;
}
