import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, symlinkSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClueError } from '@clue/shared';
import { ProviderRuntime, ProviderError, normalizeProviderError, Logger, createApplicationHost, type LogEntry } from '../index.js';

const fixture = fileURLToPath(new URL('../../test-fixtures/providers/acme/', import.meta.url));
function temp(): string { return mkdtempSync(join(tmpdir(), 'clue-provider-runtime-')); }
function copyAcme(root: string, directory = 'acme', id = 'acme'): string {
  const target = join(root, directory);
  cpSync(fixture, target, { recursive: true });
  if (id !== 'acme') writeFileSync(join(target, 'acme.yml'), readFileSync(join(target, 'acme.yml'), 'utf8').replace('id: acme\n', `id: ${id}\n`));
  return target;
}
const secret = 'secret-API-key-EXAMPLE';
const account = 'private-account-1234';
const body = 'RAW_RESPONSE_BODY_EXAMPLE';
const correlation = '14300000-0000-4000-8000-000000000001';

function assertSafe(value: unknown): void {
  const serialized = JSON.stringify(value);
  for (const forbidden of [secret, account, body, 'Bearer abc123', 'internal-stack']) assert.equal(serialized.includes(forbidden), false, serialized);
}

describe('Provider runtime', () => {
  it('discovers Acme without any core registration and isolates registry snapshots', async () => {
    const root = temp();
    try {
      copyAcme(root);
      const runtime = new ProviderRuntime({ directory: root, env: { ACME_API_KEY: secret } });
      assert.deepEqual(await runtime.discover(), [join(root, 'acme')]);
      await runtime.start();
      assert.equal(runtime.isAvailable('acme'), true);
      assert.equal(runtime.listStatuses()[0]?.state, 'AVAILABLE');
      const provider = runtime.get('acme'); assert.ok(provider);
      assert.equal((await provider.getModel('acme-example'))?.id, 'acme-example');
      const snapshot = runtime.list();
      (snapshot[0]!.capabilities as { textGeneration?: boolean }).textGeneration = false;
      assert.equal(runtime.list()[0]?.capabilities.textGeneration, true);
      const models = await provider.listModels();
      models[0]!.name = 'changed';
      assert.equal((await provider.listModels())[0]?.name, 'Acme Example');
      assertSafe(runtime.list());
      assertSafe(runtime);
      assert.equal('env' in runtime, false);
      assert.equal(JSON.stringify(runtime.list()).includes('apiKey":'), false);
      await provider.dispose();
      assert.equal(runtime.isAvailable('acme'), false);
      assert.equal(runtime.listStatuses()[0]?.state, 'DISPOSED');
      await assert.rejects(provider.listModels(), ProviderError);
      await runtime.dispose(); await runtime.dispose();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('exposes only manifest-authorized environment variables to each provider config resolver', async () => {
    const root = temp();
    const state = globalThis as typeof globalThis & { clueProviderEnvironment?: string[] };
    try {
      const directory = copyAcme(root);
      writeFileSync(join(directory, 'config.js'), `export function resolveConfig(env) { globalThis.clueProviderEnvironment = Object.keys(env).sort(); return { apiKey: env.ACME_API_KEY }; }`);
      const runtime = new ProviderRuntime({ directory: root, env: {
        ACME_API_KEY: secret,
        NVIDIA_NIM_API_KEY: 'nvidia-secret-must-not-cross',
        OPENAI_API_KEY: 'openai-secret-must-not-cross',
        PATH: '/usr/bin',
      } });
      await runtime.start();
      assert.deepEqual(state.clueProviderEnvironment, ['ACME_API_KEY']);
      assert.equal(runtime.isAvailable('acme'), true);
      assertSafe(runtime.list());
      await runtime.dispose();
    } finally {
      delete state.clueProviderEnvironment;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('confines direct loads to immediate provider directories under the configured root', async () => {
    const root = temp();
    const outside = temp();
    try {
      const valid = copyAcme(root);
      const external = copyAcme(outside);
      const nestedRoot = join(root, 'nested');
      mkdirSync(nestedRoot);
      const nested = copyAcme(nestedRoot);
      const escapingLink = join(root, 'escape');
      symlinkSync(external, escapingLink, 'dir');
      const nestedLink = join(root, 'nested-link');
      symlinkSync(nested, nestedLink, 'dir');
      const runtime = new ProviderRuntime({ directory: root, env: { ACME_API_KEY: secret } });

      for (const rejected of [external, escapingLink, nested, nestedLink, root, join(root, 'missing')]) {
        await assert.rejects(runtime.load(rejected), (error: unknown) => {
          assert.ok(error instanceof ProviderError);
          const serialized = JSON.stringify(error.toSerializable());
          assert.equal(serialized.includes(root), false);
          assert.equal(serialized.includes(outside), false);
          assert.equal('cause' in error.toSerializable(), false);
          assertSafe(error.toSerializable());
          return true;
        });
      }
      assert.equal(runtime.listStatuses().length, 0);
      const provider = await runtime.load(valid);
      assert.equal(provider.metadata.id, 'acme');
      assert.equal(runtime.isAvailable('acme'), true);
      assert.equal(runtime.listStatuses()[0]?.state, 'AVAILABLE');
      await runtime.dispose();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('applies confinement during discovery with a symlinked configured root', async () => {
    const root = temp();
    const outside = temp();
    try {
      copyAcme(root);
      const external = copyAcme(outside);
      symlinkSync(external, join(root, 'external-provider'), 'dir');
      const rootAlias = join(outside, 'configured-root');
      symlinkSync(root, rootAlias, 'dir');
      const runtime = new ProviderRuntime({ directory: rootAlias, env: { ACME_API_KEY: secret } });
      await runtime.start();
      assert.deepEqual(runtime.list().map((provider) => provider.id), ['acme']);
      assert.equal(runtime.listStatuses().length, 1);
      assert.equal(runtime.listStatuses()[0]?.state, 'AVAILABLE');
      await assert.rejects(runtime.load(join(rootAlias, 'external-provider')), ProviderError);
      assert.equal(runtime.listStatuses()[0]?.state, 'AVAILABLE');
      await runtime.dispose();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('deduplicates concurrent loads, including aliases, and disposes exactly once', async () => {
    const root = temp();
    const state = globalThis as typeof globalThis & {
      clueLoadReady?: () => void;
      clueLoadGate?: Promise<void>;
      clueInitializeCount?: number;
      clueDisposeCount?: number;
    };
    let ready!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolveStarted) => { ready = resolveStarted; });
    state.clueLoadReady = ready;
    state.clueLoadGate = new Promise<void>((resolveGate) => { release = resolveGate; });
    state.clueInitializeCount = 0;
    state.clueDisposeCount = 0;
    try {
      const directory = copyAcme(root);
      const alias = join(root, 'alias');
      symlinkSync(directory, alias, 'dir');
      writeFileSync(join(directory, 'base.js'), `export const resolveConfig=()=>({}); export function createProvider(metadata){return {metadata, validateConfig(){return {ok:true}}, async initialize(){globalThis.clueInitializeCount++; globalThis.clueLoadReady(); await globalThis.clueLoadGate}, async dispose(){globalThis.clueDisposeCount++}, async listModels(){return []}, async getModel(){}}}`);
      const runtime = new ProviderRuntime({ directory: root, env: {} });
      const first = runtime.load(directory);
      await started;
      const second = runtime.load(directory);
      const third = runtime.load(alias);
      release();
      const [one, two, three] = await Promise.all([first, second, third]);
      assert.strictEqual(one, two);
      assert.strictEqual(one, three);
      assert.strictEqual(await runtime.load(directory), one);
      assert.equal(state.clueInitializeCount, 1);
      assert.equal(runtime.list().length, 1);
      assert.equal(runtime.isAvailable('acme'), true);
      assert.equal(runtime.listStatuses().length, 1);
      assert.equal(runtime.listStatuses()[0]?.state, 'AVAILABLE');
      await Promise.all([runtime.dispose(), runtime.dispose()]);
      assert.equal(state.clueDisposeCount, 1);
      assert.equal(runtime.listStatuses()[0]?.state, 'DISPOSED');
    } finally {
      delete state.clueLoadReady;
      delete state.clueLoadGate;
      delete state.clueInitializeCount;
      delete state.clueDisposeCount;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('preserves duplicate-ID protection for concurrently loaded different directories', async () => {
    const root = temp();
    const state = globalThis as typeof globalThis & {
      clueDuplicateReady?: () => void;
      clueDuplicateGate?: Promise<void>;
      clueDuplicateDisposals?: number;
    };
    let release!: () => void;
    let bothReady!: () => void;
    let initialized = 0;
    const ready = new Promise<void>((done) => { bothReady = done; });
    state.clueDuplicateReady = () => { if (++initialized === 2) bothReady(); };
    state.clueDuplicateGate = new Promise<void>((done) => { release = done; });
    state.clueDuplicateDisposals = 0;
    try {
      const first = copyAcme(root, 'first');
      const second = copyAcme(root, 'second');
      const implementation = `export const resolveConfig=()=>({}); export function createProvider(metadata){return {metadata, validateConfig(){return {ok:true}}, async initialize(){globalThis.clueDuplicateReady(); await globalThis.clueDuplicateGate}, async dispose(){globalThis.clueDuplicateDisposals++}, async listModels(){return []}, async getModel(){}}}`;
      writeFileSync(join(first, 'base.js'), implementation);
      writeFileSync(join(second, 'base.js'), implementation);
      const runtime = new ProviderRuntime({ directory: root, env: {} });
      const result = Promise.allSettled([runtime.load(first), runtime.load(second)]);
      await ready;
      release();
      const outcomes = await result;
      assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
      assert.equal(outcomes.filter((outcome) => outcome.status === 'rejected').length, 1);
      assert.equal(runtime.list().length, 1);
      assert.equal(runtime.isAvailable('acme'), true);
      assert.deepEqual(runtime.listStatuses().map((status) => status.state).sort(), ['AVAILABLE', 'FAILED']);
      assert.equal(state.clueDuplicateDisposals, 1);
      await runtime.dispose();
      assert.equal(state.clueDuplicateDisposals, 2);
    } finally {
      delete state.clueDuplicateReady;
      delete state.clueDuplicateGate;
      delete state.clueDuplicateDisposals;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('isolates malformed manifests, invalid exports, duplicates and missing credentials', async () => {
    const root = temp(); const logs: LogEntry[] = [];
    try {
      const invalid = copyAcme(root, '00-invalid');
      writeFileSync(join(invalid, 'acme.yml'), 'id: [invalid');
      // If malformed manifest is ever imported, this creates a marker.
      writeFileSync(join(invalid, 'base.js'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(join(root, 'executed'))}, 'bad');`);
      const missing = copyAcme(root, '01-missing', 'missing');
      writeFileSync(join(missing, 'config.js'), 'export function resolveConfig() { return {}; }');
      const invalidExports = copyAcme(root, '02-exports', 'exports');
      writeFileSync(join(invalidExports, 'base.js'), 'export const notAProvider = true;');
      const mismatch = copyAcme(root, '02-mismatch', 'mismatch');
      writeFileSync(join(mismatch, 'base.js'), `export const resolveConfig=()=>({}); export function createProvider(){return {metadata:{id:'wrong'}, validateConfig(){return {ok:true}}, async initialize(){}, async dispose(){}, async listModels(){return []}, async getModel(){}}}`);
      copyAcme(root, '03-valid');
      copyAcme(root, '04-duplicate');
      copyAcme(root, '05-other', 'other');
      const runtime = new ProviderRuntime({ directory: root, env: { ACME_API_KEY: secret }, logger: new Logger('test', 'debug', undefined, (entry) => logs.push(entry)) });
      await runtime.start();
      assert.deepEqual(runtime.list().map((p) => p.id), ['acme', 'other']);
      assert.deepEqual(runtime.listStatuses().map((s) => s.state), ['FAILED', 'FAILED', 'FAILED', 'FAILED', 'AVAILABLE', 'FAILED', 'AVAILABLE']);
      assert.equal(existsSync(join(root, 'executed')), false);
      assertSafe(runtime.listStatuses()); assertSafe(logs);
      assert.equal(JSON.stringify(runtime.listStatuses()).includes(secret), false);
      await runtime.dispose();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('rejects entry and adapter symlinks outside the provider before execution', async () => {
    const root = temp();
    try {
      const outside = join(root, 'escape.js'); writeFileSync(outside, `throw new Error('${secret}')`);
      const a = copyAcme(root, 'a'); rmSync(join(a, 'base.js')); symlinkSync(outside, join(a, 'base.js'));
      const b = copyAcme(root, 'b', 'b'); rmSync(join(b, 'helpers/errors.js')); symlinkSync(outside, join(b, 'helpers/errors.js'));
      const runtime = new ProviderRuntime({ directory: root, env: { ACME_API_KEY: secret } });
      await runtime.start();
      assert.deepEqual(runtime.listStatuses().map((s) => s.state), ['FAILED', 'FAILED']);
      assertSafe(runtime.listStatuses()); await runtime.dispose();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('revalidates local logos when loading after a symlink swap', async () => {
    const root = temp();
    try {
      const dir = copyAcme(root);
      const outside = join(root, 'outside.svg'); writeFileSync(outside, '<svg/>');
      rmSync(join(dir, 'assets/logo.svg')); symlinkSync(outside, join(dir, 'assets/logo.svg'));
      const runtime = new ProviderRuntime({ directory: root, env: { ACME_API_KEY: secret } });
      await runtime.start();
      assert.equal(runtime.isAvailable('acme'), false);
      assert.equal(runtime.listStatuses()[0]?.state, 'FAILED');
      await runtime.dispose();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('cleans failed initialization and shuts down initialized providers once', async () => {
    const root = temp();
    try {
      const fail = copyAcme(root, 'a-fail', 'fail');
      const marker = join(root, 'cleanup');
      writeFileSync(join(fail, 'base.js'), `import { writeFileSync } from 'node:fs';\nexport function resolveConfig() {return {}};\nexport function createProvider(metadata) {return {metadata, validateConfig(){return {ok:true}}, async initialize(){throw new Error(${JSON.stringify(secret)})}, async dispose(){writeFileSync(${JSON.stringify(marker)},'disposed')}, async listModels(){return []}, async getModel(){}}}`);
      copyAcme(root, 'b-good');
      const runtime = new ProviderRuntime({ directory: root, env: { ACME_API_KEY: secret } });
      await Promise.all([runtime.start(), runtime.start()]);
      assert.equal(readFileSync(marker, 'utf8'), 'disposed');
      assert.equal(runtime.isAvailable('acme'), true);
      assertSafe(runtime.listStatuses());
      await Promise.all([runtime.dispose(), runtime.dispose()]);
      assert.equal(runtime.isAvailable('acme'), false);
      assert.equal(runtime.listStatuses().find((x) => x.id === 'acme')?.state, 'DISPOSED');
      await assert.rejects(runtime.start(), ProviderError);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('waits for in-flight initialization during shutdown and does not publish it', async () => {
    const root = temp();
    const state = globalThis as typeof globalThis & { clueReady?: () => void; clueGate?: Promise<void> };
    let ready!: () => void; let release!: () => void;
    const started = new Promise<void>((r) => { ready = r; });
    state.clueReady = ready; state.clueGate = new Promise<void>((r) => { release = r; });
    try {
      const dir = copyAcme(root); const marker = join(root, 'disposed');
      writeFileSync(join(dir, 'base.js'), `import { writeFileSync } from 'node:fs'; export const resolveConfig=()=>({}); export function createProvider(metadata){return {metadata, validateConfig(){return {ok:true}}, async initialize(){globalThis.clueReady(); await globalThis.clueGate}, async dispose(){writeFileSync(${JSON.stringify(marker)},'yes')}, async listModels(){return []}, async getModel(){}}}`);
      const runtime = new ProviderRuntime({ directory: root, env: {} });
      const loading = runtime.load(dir); await started;
      const shutdown = runtime.dispose(); release();
      await assert.rejects(loading, ProviderError); await shutdown;
      assert.equal(runtime.isAvailable('acme'), false);
      assert.equal(readFileSync(marker, 'utf8'), 'yes');
    } finally { delete state.clueReady; delete state.clueGate; rmSync(root, { recursive: true, force: true }); }
  });

  it('records disposal failure without exposing provider errors or blocking other cleanup', async () => {
    const root = temp();
    try {
      const fail = copyAcme(root, 'a-fail', 'fail'); copyAcme(root, 'b-good');
      writeFileSync(join(fail, 'base.js'), `export const resolveConfig=()=>({}); export function createProvider(metadata){return {metadata, validateConfig(){return {ok:true}}, async initialize(){}, async dispose(){throw new Error(${JSON.stringify(secret)})}, async listModels(){return []}, async getModel(){}}}`);
      const runtime = new ProviderRuntime({ directory: root, env: { ACME_API_KEY: secret } });
      await runtime.start(); await runtime.dispose();
      assert.equal(runtime.list().length, 0);
      assert.equal(runtime.listStatuses().find((s) => s.id === 'fail')?.state, 'FAILED');
      assert.equal(runtime.listStatuses().find((s) => s.id === 'acme')?.state, 'DISPOSED');
      assertSafe(runtime.listStatuses());
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('starts and disposes providers with the application host', async () => {
    const root = temp();
    try {
      copyAcme(root);
      const host = createApplicationHost({ providerDirectory: root, env: { ACME_API_KEY: secret } });
      await host.start();
      assert.equal(host.providerRuntime.isAvailable('acme'), true);
      await host.stop();
      assert.equal(host.providerRuntime.isAvailable('acme'), false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('normalizes provider failures on model operations and never logs native errors', async () => {
    const root = temp(); const logs: LogEntry[] = [];
    try {
      const dir = copyAcme(root);
      writeFileSync(join(dir, 'models.js'), `export const models=[]`);
      writeFileSync(join(dir, 'base.js'), `export const resolveConfig = () => ({}); export function createProvider(metadata) {return {metadata, validateConfig(){return {ok:true}}, async initialize(){}, async dispose(){}, async listModels(){throw {status:401, headers:{authorization:'Bearer abc123'}, body:${JSON.stringify(body)}, account:${JSON.stringify(account)}, key:${JSON.stringify(secret)}}}, async getModel(){throw {code:'ETIMEDOUT'}}}}`);
      const runtime = new ProviderRuntime({ directory: root, env: {}, logger: new Logger('runtime', 'debug', undefined, (x) => logs.push(x)) });
      await runtime.start(); const provider = runtime.get('acme'); assert.ok(provider);
      await assert.rejects(provider.listModels({ correlationId: correlation }), (error: unknown) => {
        assert.ok(error instanceof ProviderError); assert.equal(error.code, 'PROVIDER_AUTH_ERROR'); assert.equal(error.toSerializable().correlationId, correlation); assertSafe(error.toSerializable()); return true;
      });
      await assert.rejects(provider.getModel('x'), (error: unknown) => error instanceof ProviderError && error.code === 'PROVIDER_TIMEOUT' && error.retryable);
      assertSafe(logs); await runtime.dispose();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('Provider error security', () => {
  it('maps structured NVIDIA-like and Google-like errors, rate limits and timeouts safely', () => {
    const native = { status: 401, response: { status: 401, body, headers: { authorization: 'Bearer abc123', 'x-api-key': secret }, nested: { account } }, message: `${secret} ${account} internal-stack` };
    const nvidiaAdapter = (error: unknown) => (error as typeof native).status === 401 ? 'PROVIDER_AUTH_ERROR' as const : 'PROVIDER_UNKNOWN_ERROR' as const;
    const googleAdapter = (error: unknown) => (error as typeof native).response.status === 429 ? 'PROVIDER_RATE_LIMIT' as const : 'PROVIDER_REQUEST_ERROR' as const;
    const auth = normalizeProviderError(native, 'nvidia', nvidiaAdapter, correlation);
    assert.equal(auth.code, 'PROVIDER_AUTH_ERROR'); assert.equal(auth.correlationId, correlation); assertSafe(auth.toSerializable());
    const rate = normalizeProviderError({ ...native, response: { ...native.response, status: 429 } }, 'google', googleAdapter);
    assert.equal(rate.code, 'PROVIDER_RATE_LIMIT'); assert.equal(rate.retryable, true); assertSafe(rate.toSerializable());
    const google = normalizeProviderError(native, 'google', googleAdapter); assert.equal(google.code, 'PROVIDER_REQUEST_ERROR'); assertSafe(google.toSerializable());
    const timeout = normalizeProviderError({ code: 'ETIMEDOUT', message: secret }, 'google', (err) => (err as { code: string }).code === 'ETIMEDOUT' ? 'PROVIDER_TIMEOUT' : 'PROVIDER_UNKNOWN_ERROR');
    assert.equal(timeout.code, 'PROVIDER_TIMEOUT'); assert.equal(timeout.retryable, true); assertSafe(timeout.toSerializable());
    for (const malformed of [null, 42, secret, { nested: { body, account } }]) {
      const result = normalizeProviderError(malformed, 'google', googleAdapter);
      if (malformed === null) assert.equal(result.code, 'PROVIDER_UNKNOWN_ERROR');
      assertSafe(result.toSerializable());
    }
    const unknown = normalizeProviderError(native, 'google', () => { throw new Error(secret); }, secret);
    assert.equal(unknown.code, 'PROVIDER_UNKNOWN_ERROR'); assert.equal(unknown.correlationId, undefined); assertSafe(unknown.toSerializable());
  });

  it('ignores arbitrary messages, nested details and causes, even after mutation', () => {
    const error = new ProviderError({ kind: 'invalid_configuration', providerId: 'acme', message: secret, details: { headers: { authorization: 'Bearer abc123' }, body, account }, cause: new Error('internal-stack'), correlationId: correlation });
    assertSafe(error.toSerializable());
    if (error.details) error.details.body = body;
    error.message = secret;
    assertSafe(error.toSerializable());
    assert.equal('cause' in error.toSerializable(), false);
    const existing = new ClueError({ code: 'EXAMPLE', message: 'existing behavior', details: { safe: 'value' } });
    assert.equal(existing.toSerializable().message, 'existing behavior');
    assert.deepEqual(existing.toSerializable().details, { safe: 'value' });
    assert.equal(resolve(fixture).includes('acme'), true);
  });
});
