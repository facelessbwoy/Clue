import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseProviderManifest, providerMetadataFromManifest, providerModelSchema, ProviderError,
  NoOpLogger, type IProvider, type ProviderConfiguration, type ProviderConfigurationValidation,
  type ProviderContext, type ProviderModel,
} from '../index.js';

const base = `id: example\nname: Example\nversion: 1.0.0\nentry: ./index.js\ncapabilities: {}\nauthentication:\n  type: apiKey\n`;

describe('Phase 6.1 provider contract', () => {
  it('parses YAML, optional metadata, and normalized logo references without fetching', () => {
    const manifest = parseProviderManifest(base + 'description: Test provider\nlogo:\n  type: url\n  value: https://example.com/favicon.ico\n', '/not/used');
    const metadata = providerMetadataFromManifest(manifest);
    assert.equal(metadata.description, 'Test provider');
    assert.deepEqual(metadata.logo, { type: 'url', value: 'https://example.com/favicon.ico' });
    assert.equal('entry' in metadata, false);
    assert.deepEqual(metadata.capabilities, {});
    assert.equal(providerMetadataFromManifest(parseProviderManifest(base, '/not/used')).logo, undefined);
  });

  it('rejects malformed YAML, missing identities, invalid fields and unsafe URL logos', () => {
    for (const input of [
      'id: [unterminated', base + 'id: other\n', base.replace('id: example\n', ''),
      base.replace('name: Example\n', ''), base.replace('version: 1.0.0\n', ''),
      base.replace('id: example', 'id: ../bad'), base.replace('version: 1.0.0', 'version: latest'),
      base.replace('entry: ./index.js', 'entry: ../index.js'), base + 'unknown: true\n',
      ...['http://example.com/x.png', 'javascript:alert(1)', 'data:image/png;base64,AA', 'https://user:pass@example.com/x'].map((url) => base + `logo:\n  type: url\n  value: "${url}"\n`),
      base + 'logo:\n  type: asset\n  value: ./assets/logo.exe\n',
    ]) {
      assert.throws(() => parseProviderManifest(input, '/not/used'), (err: unknown) => err instanceof ProviderError && err.kind === 'invalid_manifest');
    }
  });

  it('confines existing local image assets including symlink targets to provider assets', () => {
    const root = mkdtempSync(join(tmpdir(), 'clue-provider-'));
    try {
      const provider = join(root, 'provider');
      mkdirSync(join(provider, 'assets', 'nested'), { recursive: true });
      writeFileSync(join(provider, 'assets', 'nested', 'logo.svg'), '<svg/>');
      for (const extension of ['png', 'webp', 'jpg', 'jpeg', 'ico', 'SVG']) writeFileSync(join(provider, 'assets', `logo.${extension}`), 'fixture');
      writeFileSync(join(provider, 'outside.png'), 'outside');
      writeFileSync(join(root, 'outside.svg'), 'outside');
      symlinkSync(join(root, 'outside.svg'), join(provider, 'assets', 'escape.svg'));
      const withLogo = (value: string) => base + `logo:\n  type: asset\n  value: "${value}"\n`;
      for (const extension of ['png', 'webp', 'jpg', 'jpeg', 'ico', 'SVG']) {
        assert.equal(parseProviderManifest(withLogo(`./assets/logo.${extension}`), provider).logo?.type, 'asset');
      }
      const manifest = parseProviderManifest(withLogo('./assets/nested/logo.svg'), provider);
      assert.deepEqual(providerMetadataFromManifest(manifest).logo, { type: 'asset', value: './assets/nested/logo.svg' });
      for (const value of ['./assets/../outside.png', './assets/nested/../../outside.png', './outside.png', '../outside.svg', '/tmp/logo.svg', './assets/escape.svg', './assets/missing.png', './assets/nested\\\\logo.svg']) {
        assert.throws(() => parseProviderManifest(withLogo(value), provider), (err: unknown) => err instanceof ProviderError && err.message.toLowerCase().includes('logo'));
      }
      const externalAssets = join(root, 'external'); mkdirSync(externalAssets);
      writeFileSync(join(externalAssets, 'logo.svg'), '<svg/>');
      const another = join(root, 'another'); mkdirSync(another);
      symlinkSync(externalAssets, join(another, 'assets'));
      assert.throws(() => parseProviderManifest(withLogo('./assets/logo.svg'), another), ProviderError);
      const inside = join(root, 'inside'); mkdirSync(join(inside, 'other'), { recursive: true });
      writeFileSync(join(inside, 'other', 'logo.svg'), '<svg/>');
      symlinkSync(join(inside, 'other'), join(inside, 'assets'));
      assert.throws(() => parseProviderManifest(withLogo('./assets/logo.svg'), inside), ProviderError);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('keeps unknown capabilities absent and validates positive limits', () => {
    const model = providerModelSchema.parse({ id: 'm', providerId: 'example', name: 'Model', capabilities: { textGeneration: true, vision: false }, limits: { contextWindow: 8192, maxOutputTokens: 1024 } });
    assert.equal(model.capabilities.textGeneration, true);
    assert.equal(model.capabilities.vision, false);
    assert.equal(model.capabilities.reasoning, undefined);
    for (const value of [{ capabilities: { reasoning: 'yes' } }, { limits: { contextWindow: 0 } }, { limits: { maxOutputTokens: -1 } }, { capabilities: { providerSpecific: true } }]) {
      assert.equal(providerModelSchema.safeParse({ id: 'm', providerId: 'example', name: 'Model', capabilities: {}, ...value }).success, false);
    }
  });

  it('supports a mock provider lifecycle, lookup, and structured errors', async () => {
    const metadata = providerMetadataFromManifest(parseProviderManifest(base, '/unused'));
    const models: ProviderModel[] = [providerModelSchema.parse({ id: 'm', providerId: metadata.id, name: 'Model', capabilities: { streaming: true } })];
    class MockProvider implements IProvider {
      readonly metadata = metadata;
      initialized = false;
      validateConfig(config: ProviderConfiguration): ProviderConfigurationValidation {
        return typeof config.key === 'string' ? { ok: true } : { ok: false, issues: [{ path: 'key', message: 'Required' }] };
      }
      async initialize(config: ProviderConfiguration, _context: ProviderContext): Promise<void> {
        if (!this.validateConfig(config).ok) throw new ProviderError({ kind: 'invalid_configuration', message: 'Invalid configuration', providerId: metadata.id });
        this.initialized = true;
      }
      async dispose(): Promise<void> { this.initialized = false; }
      async listModels(): Promise<readonly ProviderModel[]> { return models; }
      async getModel(id: string): Promise<ProviderModel | undefined> { return models.find((model) => model.id === id); }
    }
    const provider = new MockProvider();
    await assert.rejects(provider.initialize({}, { logger: new NoOpLogger() }), (err: unknown) => err instanceof ProviderError && err.toSerializable().code === 'CLUE_PROVIDER_INVALID_CONFIGURATION');
    await provider.initialize({ key: 'secret' }, { logger: new NoOpLogger() });
    assert.equal(provider.initialized, true);
    assert.deepEqual(await provider.listModels(), models);
    assert.deepEqual(await provider.getModel('m'), models[0]);
    assert.equal(await provider.getModel('missing'), undefined);
    await provider.dispose();
    assert.equal(provider.initialized, false);
  });
});
