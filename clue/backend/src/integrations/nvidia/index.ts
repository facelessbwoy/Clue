import type { IProvider, ProviderConfiguration, ProviderConfigurationValidation, ProviderOperationContext } from '../../providers/provider.js';
import type { ProviderChatRequest, ProviderMetadata } from '../../providers/types.js';
import { nimConfigSchema, type NimConfig } from './config.js';
import { NimModels } from './models.js';
import { completeChat, streamChat } from './chat.js';
import { createNimCodexResponse } from './codex.js';
export { resolveConfig } from './config.js';

export function createProvider(metadata: ProviderMetadata): IProvider {
  let config: NimConfig | undefined; let models: NimModels | undefined;
  const requireConfig = () => { if (!config) throw { code: 'INVALID_REQUEST' }; return config; };
  return {
    metadata,
    validateConfig(candidate: ProviderConfiguration): ProviderConfigurationValidation {
      if (!nimConfigSchema.shape.apiKey.safeParse(candidate.apiKey).success) return { ok: false, reason: 'missing_credentials', issues: [] };
      return nimConfigSchema.safeParse(candidate).success ? { ok: true } : { ok: false, issues: [] };
    },
    async initialize(candidate) { const parsed = nimConfigSchema.safeParse(candidate); if (!parsed.success) throw { code: 'INVALID_REQUEST' }; config = parsed.data; models = new NimModels(config); },
    async dispose() { config = undefined; models = undefined; },
    async listModels(context?: ProviderOperationContext) { requireConfig(); return models!.list(context?.refresh); },
    async getModel(id, context) { requireConfig(); return (await models!.list(context?.refresh)).find((model) => model.id === id); },
    completeChat(request: ProviderChatRequest) { return completeChat(requireConfig(), request); },
    streamChat(request: ProviderChatRequest) { return streamChat(requireConfig(), request); },
    codexResponses(request: unknown, signal?: AbortSignal) { return createNimCodexResponse(requireConfig(), request, signal); },
  };
}
