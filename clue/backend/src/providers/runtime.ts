import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { NoOpLogger, type ILogger } from '../core/logging/logger.js';
import { ProviderError, normalizeProviderError, type ProviderErrorAdapter } from './errors.js';
import { parseProviderManifest, providerEnvironmentFromManifest, providerMetadataFromManifest, type ProviderManifest } from './manifest.js';
import { type IProvider, type ProviderLoader, type ProviderModule, type ProviderOperationContext } from './provider.js';
import { InMemoryProviderRegistry } from './registry.js';
import { providerModelSchema, type ProviderMetadata, type ProviderChatRequest, type ProviderChatStreamEvent } from './types.js';

export type ProviderState = 'DISCOVERED' | 'MANIFEST_VALIDATED' | 'MODULE_LOADED' | 'CONFIG_VALIDATED' | 'INITIALIZED' | 'REGISTERED' | 'AVAILABLE' | 'FAILED' | 'DISPOSED';
export interface ProviderStatus { readonly directory: string; readonly id?: string | undefined; readonly state: ProviderState; readonly error?: ReturnType<ProviderError['toSerializable']> | undefined; readonly failedAt?: ProviderState | undefined; }
export interface ProviderRuntimeOptions { readonly directory?: string | undefined; readonly env?: NodeJS.ProcessEnv | undefined; readonly logger?: ILogger | undefined; }

/** External installed providers live at backend/providers, not in the core source tree. */
export const DEFAULT_PROVIDER_DIRECTORY = fileURLToPath(new URL('../../providers/', import.meta.url));

function inside(root: string, child: string): boolean {
  const path = relative(root, child);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}
async function confinedFile(directory: string, path: string): Promise<string> {
  const root = await realpath(directory);
  const file = await realpath(resolve(root, path));
  if (!inside(root, file) || !(await stat(file)).isFile()) throw new Error('invalid file');
  return file;
}
function validProvider(value: unknown): value is IProvider {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return ['validateConfig', 'initialize', 'dispose', 'listModels', 'getModel'].every((key) => typeof p[key] === 'function');
}
function frozenMetadata(metadata: ProviderMetadata): ProviderMetadata {
  const copy = structuredClone(metadata);
  Object.freeze(copy.capabilities); Object.freeze(copy.authentication);
  if (copy.logo) Object.freeze(copy.logo);
  return Object.freeze(copy);
}

/** Filesystem-driven runtime. Executable providers are trusted in-process code, not sandboxed. */
export class ProviderRuntime implements ProviderLoader {
  private readonly registry = new InMemoryProviderRegistry();
  private readonly directory: string;
  readonly #env: NodeJS.ProcessEnv;
  private readonly logger: ILogger;
  private readonly statuses = new Map<string, ProviderStatus>();
  private startPromise?: Promise<void> | undefined;
  private disposePromise?: Promise<void> | undefined;
  private closed = false;
  private readonly pendingLoads = new Set<Promise<IProvider>>();
  private readonly loadsByDirectory = new Map<string, Promise<IProvider>>();

  constructor(options: ProviderRuntimeOptions = {}) {
    this.directory = resolve(options.directory ?? DEFAULT_PROVIDER_DIRECTORY);
    this.#env = { ...(options.env ?? process.env) };
    this.logger = options.logger?.child('ProviderRuntime') ?? new NoOpLogger();
  }
  private state(directory: string, state: ProviderState, id?: string, error?: ProviderError, failedAt?: ProviderState): void {
    this.statuses.set(directory, { directory, state, ...(id ? { id } : {}), ...(error ? { error: error.toSerializable() } : {}), ...(failedAt ? { failedAt } : {}) });
    try { this.logger.info('Provider lifecycle transition', { state, ...(id ? { providerId: id } : {}) }); } catch { /* logging cannot break provider lifecycle */ }
  }
  listStatuses(): readonly ProviderStatus[] { return structuredClone([...this.statuses.values()]); }
  list(): readonly ProviderMetadata[] { return this.registry.list(); }
  get(id: string): IProvider | undefined { return this.registry.get(id); }
  isAvailable(id: string): boolean { return this.registry.has(id); }
  async unregister(id: string): Promise<void> {
    let failure: ProviderError | undefined;
    try { await this.registry.unregister(id); }
    catch { failure = new ProviderError({ kind: 'disposal_failed', providerId: id }); }
    for (const [directory, status] of this.statuses) {
      if (status.id === id && status.state === 'AVAILABLE') this.state(directory, failure ? 'FAILED' : 'DISPOSED', id, failure);
    }
    if (failure) throw failure;
  }

  async discover(): Promise<readonly string[]> {
    try {
      const entries = await readdir(this.directory, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).map((entry) => join(this.directory, entry.name)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
      throw new ProviderError({ kind: 'discovery_failed' });
    }
  }
  start(): Promise<void> {
    if (this.closed) return Promise.reject(new ProviderError({ kind: 'unavailable' }));
    if (!this.startPromise) this.startPromise = this.startAll();
    return this.startPromise;
  }
  private async startAll(): Promise<void> {
    const directories = await this.discover();
    for (const directory of directories) {
      if (this.closed) break;
      try { await this.load(directory); } catch { /* each failure is recorded; continue */ }
    }
  }
  load(directory: string): Promise<IProvider> {
    const task = this.loadConfined(directory);
    this.pendingLoads.add(task);
    void task.then(() => this.pendingLoads.delete(task), () => this.pendingLoads.delete(task));
    return task;
  }
  private async loadConfined(directory: string): Promise<IProvider> {
    if (this.closed) throw new ProviderError({ kind: 'unavailable' });
    let providerDirectory: string;
    try {
      const requested = resolve(directory);
      const root = await realpath(this.directory);
      // Require both the requested path and its resolved target to be immediate children.
      // The canonical root is also accepted when the configured root is itself a symlink.
      if (dirname(requested) !== this.directory && dirname(requested) !== root) {
        throw new Error('invalid provider directory');
      }
      providerDirectory = await realpath(requested);
      if (dirname(providerDirectory) !== root || !(await stat(providerDirectory)).isDirectory()) {
        throw new Error('invalid provider directory');
      }
    } catch {
      // Neither filesystem paths nor native errors cross the provider boundary.
      throw new ProviderError({ kind: 'invalid_configuration' });
    }
    if (this.closed) throw new ProviderError({ kind: 'unavailable' });

    // Canonical paths also deduplicate aliases resolving to the same provider directory.
    const pending = this.loadsByDirectory.get(providerDirectory);
    if (pending) return pending;
    const task = this.loadOne(providerDirectory);
    this.loadsByDirectory.set(providerDirectory, task);
    void task.then(
      () => this.loadsByDirectory.delete(providerDirectory),
      () => this.loadsByDirectory.delete(providerDirectory)
    );
    return task;
  }
  private async loadOne(directory: string): Promise<IProvider> {
    if (this.closed) throw new ProviderError({ kind: 'unavailable' });
    const existing = this.statuses.get(directory);
    if (existing?.state === 'AVAILABLE' && existing.id) {
      const provider = this.registry.get(existing.id);
      if (provider) return provider;
    }
    if (existing && existing.state !== 'DISPOSED') throw new ProviderError({ kind: 'invalid_configuration' });
    this.state(directory, 'DISCOVERED');
    let id: string | undefined;
    let implementation: IProvider | undefined;
    let adapter: ProviderErrorAdapter | undefined;
    let stage: ProviderState = 'DISCOVERED';
    try {
      const names = (await readdir(directory)).filter((name) => /\.ya?ml$/i.test(name)).sort();
      if (names.length !== 1) throw new ProviderError({ kind: 'invalid_manifest' });
      const manifestFile = await confinedFile(directory, names[0]!);
      if ((await stat(manifestFile)).size > 256 * 1024) throw new ProviderError({ kind: 'invalid_manifest' });
      const manifest: ProviderManifest = parseProviderManifest(await readFile(manifestFile, 'utf8'), directory);
      id = manifest.id;
      stage = 'MANIFEST_VALIDATED'; this.state(directory, stage, id);
      if (this.registry.has(id)) throw new ProviderError({ kind: 'invalid_configuration', providerId: id });
      if (!/\.(m?js)$/i.test(manifest.entry)) throw new ProviderError({ kind: 'invalid_manifest', providerId: id });
      // Both paths must resolve within this provider before either import is executed.
      const entry = await confinedFile(directory, manifest.entry);
      const errorFile = await confinedFile(directory, './helpers/errors.js');
      const errorModule: unknown = await import(pathToFileURL(errorFile).href);
      if (!errorModule || typeof errorModule !== 'object' || typeof (errorModule as { classifyError?: unknown }).classifyError !== 'function') throw new Error('invalid adapter');
      adapter = (errorModule as { classifyError: ProviderErrorAdapter }).classifyError;
      const module: unknown = await import(pathToFileURL(entry).href);
      if (!module || typeof module !== 'object' || typeof (module as ProviderModule).createProvider !== 'function' || typeof (module as ProviderModule).resolveConfig !== 'function') throw new Error('invalid module');
      stage = 'MODULE_LOADED'; this.state(directory, stage, id);
      const metadata = frozenMetadata(providerMetadataFromManifest(manifest));
      const candidate = await (module as ProviderModule).createProvider(metadata);
      if (!validProvider(candidate) || !isDeepStrictEqual(candidate.metadata, metadata)) {
        if (candidate && typeof candidate === 'object' && typeof (candidate as Partial<IProvider>).dispose === 'function') {
          try { await (candidate as Partial<IProvider>).dispose!(); } catch { /* best effort */ }
        }
        throw new Error('invalid provider');
      }
      implementation = candidate;
      const config = await (module as ProviderModule).resolveConfig(providerEnvironmentFromManifest(this.#env, manifest));
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw new ProviderError({ kind: 'invalid_configuration', providerId: id });
      const validation = implementation.validateConfig(config);
      if (!validation || validation.ok !== true) throw new ProviderError({ kind: 'invalid_configuration', providerId: id, ...(validation?.reason === 'missing_credentials' ? { field: 'credentials' as const } : {}) });
      stage = 'CONFIG_VALIDATED'; this.state(directory, stage, id);
      // Never give a plugin a logging channel that might serialize raw provider data.
      await implementation.initialize(config, { logger: new NoOpLogger() });
      stage = 'INITIALIZED'; this.state(directory, stage, id);
      if (this.closed) throw new ProviderError({ kind: 'unavailable', providerId: id });
      const wrapped = this.wrap(implementation, metadata, adapter);
      await this.registry.register(wrapped);
      if (this.closed) {
        await this.registry.unregister(id);
        implementation = undefined;
        throw new ProviderError({ kind: 'unavailable', providerId: id });
      }
      stage = 'REGISTERED'; this.state(directory, stage, id);
      this.state(directory, 'AVAILABLE', id);
      return wrapped;
    } catch (error) {
      if (implementation) {
        try { await implementation.dispose(); }
        catch { try { this.logger.warn('Provider cleanup failed', { providerId: id }); } catch { /* best effort */ } }
      }
      const safe = error instanceof ProviderError && (error.kind === 'invalid_manifest' || error.kind === 'invalid_configuration')
        ? new ProviderError({ kind: error.kind, providerId: id, ...(error.field ? { field: error.field } : {}) })
        : normalizeProviderError(error, id ?? 'unknown', adapter);
      this.state(directory, 'FAILED', id, safe, stage);
      throw safe;
    }
  }
  private wrap(impl: IProvider, metadata: ProviderMetadata, adapter: ProviderErrorAdapter): IProvider {
    let active = true;
    const guard = async <T>(fn: () => Promise<T>, context?: ProviderOperationContext): Promise<T> => {
      if (!active) throw new ProviderError({ kind: 'unavailable', providerId: metadata.id, correlationId: context?.correlationId });
      try { return await fn(); } catch (error) { throw normalizeProviderError(error, metadata.id, adapter, context?.correlationId); }
    };
    const wrapped: IProvider = Object.freeze({
      metadata,
      ...(typeof impl.codexResponses === 'function' ? {
        codexResponses: (request: unknown, signal?: AbortSignal) =>
          guard(() => impl.codexResponses!(request, signal), undefined),
      } : {}),
      validateConfig: () => ({ ok: false as const, issues: [] }),
      initialize: async () => { throw new ProviderError({ kind: 'unavailable', providerId: metadata.id }); },
      dispose: async () => {
        if (!active) return;
        if (this.registry.get(metadata.id) === wrapped) { await this.unregister(metadata.id); return; }
        active = false;
        try { await impl.dispose(); } catch (error) { throw normalizeProviderError(error, metadata.id, adapter); }
      },
      listModels: (context?: ProviderOperationContext) => guard(async () => {
        const models = await impl.listModels(context);
        if (!Array.isArray(models)) throw new Error('invalid models');
        return models.map((model) => { const parsed = providerModelSchema.parse(model); if (parsed.providerId !== metadata.id) throw new Error('invalid provider'); return parsed; });
      }, context),
      ...(typeof impl.completeChat === 'function' ? {
        completeChat: (request: ProviderChatRequest, context?: ProviderOperationContext) =>
          guard(() => impl.completeChat!(request, context), context),
      } : {}),
      ...(typeof impl.streamChat === 'function' ? {
        streamChat: (request: ProviderChatRequest, context?: ProviderOperationContext): AsyncIterable<ProviderChatStreamEvent> => ({
          async *[Symbol.asyncIterator]() {
            if (!active) throw new ProviderError({ kind: 'unavailable', providerId: metadata.id, correlationId: context?.correlationId });
            try { yield* impl.streamChat!(request, context); }
            catch (error) { throw normalizeProviderError(error, metadata.id, adapter, context?.correlationId); }
          },
        }),
      } : {}),
      getModel: (id: string, context?: ProviderOperationContext) => guard(async () => {
        const model = await impl.getModel(id, context);
        if (model === undefined) return undefined;
        const parsed = providerModelSchema.parse(model);
        if (parsed.providerId !== metadata.id || parsed.id !== id) throw new Error('invalid model');
        return parsed;
      }, context),
    });
    return wrapped;
  }
  dispose(): Promise<void> {
    if (!this.disposePromise) {
      this.closed = true;
      this.disposePromise = (async () => {
        try { await this.startPromise; } catch { /* still dispose */ }
        await Promise.allSettled([...this.pendingLoads]);
        for (const metadata of [...this.list()].reverse()) {
          try { await this.unregister(metadata.id); } catch { /* isolate disposal failures */ }
        }
      })();
    }
    return this.disposePromise;
  }
}
