import { z } from 'zod';
import type { ProviderConfiguration } from '../../providers/provider.js';

export const DEFAULT_NIM_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const modelOptions = z.record(z.object({ enableThinking: z.boolean().optional(), reasoningBudget: z.boolean().optional() }).strict());
export const nimConfigSchema = z.object({
  apiKey: z.string().trim().min(1).refine((s) => !/[\r\n]/.test(s) && s !== 'your_nvidia_api_key'),
  baseUrl: z.string().url().refine((value) => {
    try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash; } catch { return false; }
  }),
  modelOptions,
}).strict();
export type NimConfig = z.infer<typeof nimConfigSchema>;

/** Only provider-specific environment names are interpreted here. */
export function resolveConfig(env: Readonly<NodeJS.ProcessEnv>): ProviderConfiguration {
  let options: unknown = {};
  if (env.NVIDIA_NIM_MODEL_OPTIONS) {
    try { options = JSON.parse(env.NVIDIA_NIM_MODEL_OPTIONS); } catch { options = null; }
  }
  return { apiKey: env.NVIDIA_NIM_API_KEY, baseUrl: env.NVIDIA_NIM_BASE_URL || DEFAULT_NIM_BASE_URL, modelOptions: options };
}
