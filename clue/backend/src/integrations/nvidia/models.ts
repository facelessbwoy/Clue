import { z } from 'zod';
import type { ProviderModel } from '../../providers/types.js';
import type { NimConfig } from './config.js';
import { jsonRequest } from './http.js';

const CATALOG_ORG = 'qc69jvmznzxy';
const CATALOG = 'https://api.ngc.nvidia.com/v2';
const TTL_MS = 5 * 60_000;
const inventorySchema = z.object({ data: z.array(z.object({ id: z.string().min(1), capabilities: z.object({ text_generation: z.boolean().optional(), tool_calling: z.boolean().optional(), structured_output: z.boolean().optional(), reasoning: z.boolean().optional(), streaming: z.boolean().optional() }).passthrough().optional() }).passthrough()) }).passthrough();
const searchSchema = z.object({ resultTotal: z.number().int().nonnegative(), results: z.array(z.object({ groupValue: z.string(), resources: z.array(z.object({ orgName: z.string(), name: z.string(), publisher: z.string().optional(), displayName: z.string().optional(), labels: z.array(z.object({ key: z.string(), values: z.array(z.string()) }).passthrough()).optional() }).passthrough()) }).passthrough()) }).passthrough();
const detailSchema = z.object({ artifact: z.object({ publisher: z.string(), displayName: z.string(), description: z.string().optional(), shortDescription: z.string().optional(), updatedDate: z.string().optional(), labels: z.array(z.string()).optional() }).passthrough() }).passthrough();

function textOnlyCard(description: string): boolean {
  // Accept only explicit, unambiguous input and output type lines; do not infer from IDs.
  const read = (direction: string) => {
    const matches = [...description.matchAll(new RegExp(`^[ \\t]*[-*]?[ \\t]*\\*\\*${direction}[ \\t]+Type\\(s\\):\\*\\*[ \\t]*([^\\r\\n]+)`, 'gim'))];
    return matches.length === 1 ? matches[0]?.[1]?.trim().toLowerCase() : undefined;
  };
  return read('Input') === 'text' && read('Output') === 'text';
}
function safeSlug(value: string): boolean { return /^[a-zA-Z0-9._-]+$/.test(value) && value !== '.' && value !== '..'; }

/** No static fallback catalogue: only live inventory with explicit NVIDIA model-card modalities. */
export class NimModels {
  private cached?: { models: ProviderModel[]; until: number } | undefined;
  private inFlight?: Promise<ProviderModel[]> | undefined;
  constructor(private readonly config: NimConfig) {}
  async list(refresh = false): Promise<ProviderModel[]> {
    if (!refresh && this.cached && Date.now() < this.cached.until) return structuredClone(this.cached.models);
    if (this.inFlight) return structuredClone(await this.inFlight);
    const task = this.fetchModels(); this.inFlight = task;
    try { const models = await task; this.cached = { models, until: Date.now() + TTL_MS }; return structuredClone(models); }
    finally { this.inFlight = undefined; }
  }
  private async fetchModels(): Promise<ProviderModel[]> {
    const base = this.config.baseUrl.replace(/\/$/, '');
    const inventory = inventorySchema.safeParse(await jsonRequest(`${base}/models`, { Authorization: `Bearer ${this.config.apiKey}`, Accept: 'application/json' }));
    if (!inventory.success) throw { code: 'INVALID_RESPONSE' };
    const inventoryById = new Map(inventory.data.data.map((x) => [x.id, x]));
    const ids = new Set(inventoryById.keys());
    const matches = new Map<string, string>();
    const ambiguous = new Set<string>();
    const addResource = (entry: z.infer<typeof searchSchema>['results'][number]['resources'][number]) => {
      const publishers = entry.labels?.filter((label) => label.key === 'publisher').flatMap((label) => label.values) ?? [];
      const publisher = entry.publisher ?? (publishers.length === 1 ? publishers[0] : undefined);
      if (!publisher || !entry.displayName) return;
      const id = `${publisher}/${entry.displayName}`;
      if (entry.orgName !== CATALOG_ORG || !ids.has(id) || !safeSlug(entry.name)) return;
      const prior = matches.get(id);
      if (prior && prior !== entry.name) { matches.delete(id); ambiguous.add(id); }
      else if (!ambiguous.has(id)) matches.set(id, entry.name);
    };
    const search = async (query: string) => {
      let total = 0;
      for (let page = 0; page < 50; page++) {
        const q = JSON.stringify({ query, filters: [{ field: 'orgName', value: CATALOG_ORG }], page, pageSize: 200 });
        const result = searchSchema.safeParse(await jsonRequest(`${CATALOG}/search/catalog/resources/ENDPOINT?q=${encodeURIComponent(q)}`, { Accept: 'application/json' }));
        if (!result.success) throw { code: 'INVALID_RESPONSE' };
        const resources = result.data.results.filter((group) => group.groupValue === 'ENDPOINT').flatMap((group) => group.resources);
        for (const entry of resources) addResource(entry);
        total += resources.length;
        if (total >= result.data.resultTotal) return;
        if (!resources.length || page === 49) throw { code: 'INVALID_RESPONSE' };
      }
    };
    await search('*');
    // NGC's wildcard search may cap resultTotal at 100. Search unmatched inventory
    // names separately, then still require an exact publisher/display-name match.
    // The name is used only as a search term, never as modality or capability evidence.
    const missing = [...ids].filter((id) => !matches.has(id) && !ambiguous.has(id));
    let searchCursor = 0;
    const searchWorker = async () => {
      while (searchCursor < missing.length) {
        const id = missing[searchCursor++]!;
        const parts = id.split('/');
        if (parts.length === 2 && parts[1]!.length <= 200 && safeSlug(parts[1]!)) await search(parts[1]!);
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, missing.length) }, () => searchWorker()));
    const result: ProviderModel[] = [];
    const entries = [...matches.entries()].sort(([a], [b]) => a.localeCompare(b));
    let cursor = 0;
    const worker = async () => {
      while (cursor < entries.length) {
        const [id, slug] = entries[cursor++]!;
        const detail = detailSchema.safeParse(await jsonRequest(`${CATALOG}/endpoints/${CATALOG_ORG}/${encodeURIComponent(slug)}`, { Accept: 'application/json' }));
        if (!detail.success) throw { code: 'INVALID_RESPONSE' };
        const card = detail.data.artifact;
        if (`${card.publisher}/${card.displayName}` !== id || !textOnlyCard(card.description ?? '')) continue;
        // Only explicit booleans in the hosted inventory are copied. Marketing labels do not verify API capabilities.
        const caps = inventoryById.get(id)?.capabilities;
        const parameters = card.description?.match(/^\s*\|\s*\*\*Total Parameters\*\*\s*\|\s*([^|\n]+)\|/im)?.[1]?.trim();
        const contextMatch = card.description?.match(/^\s*\|\s*\*\*Context Length\*\*\s*\|\s*(?:Up to\s*)?([\d,]+)\s*(tokens?)\s*\|/im);
        const contextWindow = contextMatch ? Number(contextMatch[1]!.replace(/,/g, '')) : undefined;
        const updated = card.updatedDate && !Number.isNaN(Date.parse(card.updatedDate)) ? new Date(card.updatedDate).toISOString() : undefined;
        result.push({ id, providerId: 'nvidia', name: card.displayName,
          ...(card.shortDescription?.trim() ? { description: card.shortDescription.trim() } : {}),
          ...(parameters ? { parameters } : {}),
          inputModalities: ['text'], outputModalities: ['text'], availability: 'listed', source: 'nvidia-catalog',
          ...(updated ? { lastUpdated: updated } : {}),
          ...(contextWindow && Number.isSafeInteger(contextWindow) ? { limits: { contextWindow } } : {}),
          capabilities: {
            ...(caps?.text_generation !== undefined ? { textGeneration: caps.text_generation } : {}),
            ...(caps?.tool_calling !== undefined ? { toolCalling: caps.tool_calling } : {}),
            ...(caps?.structured_output !== undefined ? { structuredOutput: caps.structured_output } : {}),
            ...(caps?.reasoning !== undefined ? { reasoning: caps.reasoning } : {}),
            ...(caps?.streaming !== undefined ? { streaming: caps.streaming } : {}),
          },
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, entries.length) }, () => worker()));
    return result.sort((a, b) => a.id.localeCompare(b.id));
  }
}
