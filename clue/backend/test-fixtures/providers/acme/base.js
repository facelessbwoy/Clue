import { resolveConfig } from './config.js';
import { models } from './models.js';
export { resolveConfig };
export function createProvider(metadata) {
  return {
    metadata,
    validateConfig: config => config.apiKey ? { ok: true } : { ok: false, issues: [{ path: 'apiKey', message: 'required' }] },
    async initialize(config) { if (!config.apiKey) throw new Error('bad config'); },
    async dispose() {},
    async listModels() { return models; },
    async getModel(id) { return models.find(model => model.id === id); },
  };
}
