/**
 * CLUE prompt composition.
 *
 * CLUE content is supplied as additional developer messages in the turn input.
 * It is never written to Codex's CODEX_HOME instructions/configuration and never
 * replaces Codex's own system/developer instructions.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';

export const promptLayerSchema = z.enum(['policy', 'workspace', 'project', 'task', 'context']);
export type PromptLayer = z.infer<typeof promptLayerSchema>;

export interface PromptModule {
  readonly id: string;
  readonly version: string;
  readonly layer: PromptLayer;
  readonly priority: number;
  readonly enabled: boolean;
  readonly content: string;
  readonly appliesTo?: readonly string[];
}

export interface PromptContextProvider {
  readonly id: string;
  resolve(context: Readonly<Record<string, unknown>>): Promise<string | undefined>;
}

export interface PromptResolution {
  readonly modules: readonly { id: string; version: string; layer: PromptLayer; content: string }[];
  readonly context: readonly { id: string; content: string }[];
  readonly fingerprint: string;
}

const moduleSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,100}$/),
  version: z.string().min(1).max(64),
  layer: promptLayerSchema,
  priority: z.number().int().min(-1000).max(1000),
  enabled: z.boolean(),
  content: z.string().min(1).max(32_000),
  appliesTo: z.array(z.string().min(1)).optional(),
}).strict();

const layerOrder: Record<PromptLayer, number> = {
  policy: 0, workspace: 1, project: 2, task: 3, context: 4,
};

export class PromptSystem {
  private readonly modules = new Map<string, PromptModule>();
  private readonly providers = new Map<string, PromptContextProvider>();

  registerModule(input: PromptModule): void {
    const module = moduleSchema.parse(input);
    if (this.modules.has(module.id)) throw new Error('prompt_module_already_registered');
    this.modules.set(module.id, Object.freeze({ ...module, appliesTo: module.appliesTo ? [...module.appliesTo] : undefined }));
  }

  replaceModule(input: PromptModule): void {
    const module = moduleSchema.parse(input);
    this.modules.set(module.id, Object.freeze({ ...module, appliesTo: module.appliesTo ? [...module.appliesTo] : undefined }));
  }

  removeModule(id: string): boolean { return this.modules.delete(id); }

  registerContextProvider(provider: PromptContextProvider): void {
    if (!/^[a-z0-9][a-z0-9._-]{1,100}$/.test(provider.id) || this.providers.has(provider.id)) {
      throw new Error('invalid_or_duplicate_prompt_context_provider');
    }
    this.providers.set(provider.id, provider);
  }

  async resolve(agent: string, context: Readonly<Record<string, unknown>> = {}): Promise<PromptResolution> {
    const modules = [...this.modules.values()]
      .filter((item) => item.enabled && (!item.appliesTo?.length || item.appliesTo.includes(agent)))
      .sort((a, b) => layerOrder[a.layer] - layerOrder[b.layer] || a.priority - b.priority || a.id.localeCompare(b.id))
      .map(({ id, version, layer, content }) => ({ id, version, layer, content }));
    const resolvedContext: { id: string; content: string }[] = [];
    for (const provider of [...this.providers.values()].sort((a, b) => a.id.localeCompare(b.id))) {
      const content = await provider.resolve(context);
      if (content?.trim()) resolvedContext.push({ id: provider.id, content: content.trim() });
    }
    const fingerprint = createHash('sha256').update(JSON.stringify({ modules, context: resolvedContext })).digest('hex');
    return Object.freeze({ modules, context: resolvedContext, fingerprint });
  }

  /**
   * Additive Responses input. Each CLUE segment is a distinct developer message;
   * caller-owned Codex instructions/configuration are not mutated or replaced.
   */
  toAdditionalDeveloperInput(resolution: PromptResolution): readonly Record<string, unknown>[] {
    return [
      ...resolution.modules.map((item) => ({
        role: 'developer',
        content: [{ type: 'input_text', text: `[CLUE PROMPT MODULE ${item.id}@${item.version} | ${item.layer}]\n${item.content}` }],
      })),
      ...resolution.context.map((item) => ({
        role: 'developer',
        content: [{ type: 'input_text', text: `[CLUE CONTEXT ${item.id}]\n${item.content}` }],
      })),
    ];
  }

  listModules(): readonly Omit<PromptModule, 'content'>[] {
    return [...this.modules.values()].map(({ content: _content, ...metadata }) => metadata);
  }
}
