import type { IProvider, ProviderRegistry } from './provider.js';
import type { ProviderMetadata } from './types.js';
import { ProviderError } from './errors.js';

/** Registered instances are already boundary-wrapped by ProviderRuntime. */
export class InMemoryProviderRegistry implements ProviderRegistry {
  private readonly entries = new Map<string, IProvider>();
  async register(provider: IProvider): Promise<void> {
    const id = provider.metadata.id;
    if (this.entries.has(id)) throw new ProviderError({ kind: 'invalid_configuration', providerId: id });
    this.entries.set(id, provider);
  }
  get(id: string): IProvider | undefined { return this.entries.get(id); }
  list(): readonly ProviderMetadata[] { return [...this.entries.values()].map((p) => structuredClone(p.metadata)); }
  has(id: string): boolean { return this.entries.has(id); }
  async unregister(id: string): Promise<void> {
    const provider = this.entries.get(id);
    if (!provider) return;
    this.entries.delete(id);
    await provider.dispose();
  }
  async dispose(): Promise<void> {
    for (const id of [...this.entries.keys()].reverse()) {
      try { await this.unregister(id); } catch { /* continue cleanup */ }
    }
  }
}
