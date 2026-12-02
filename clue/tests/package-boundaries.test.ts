/**
 * Tests for Package Build Boundaries and Contract Conformance.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BackendRuntime, BACKEND_MODULE_METADATA } from '../backend/dist/index.js';
import { FrontendRuntime, FRONTEND_MODULE_METADATA } from '../frontend/dist/index.js';
import { moduleMetadataSchema } from '../shared/dist/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const clueRoot = resolve(__dirname, '..');

describe('Package Boundaries and Architectural Isolation', () => {
  it('ensures all packages have distinct package.json manifests with export maps', () => {
    const packages = ['shared', 'backend', 'frontend'];

    for (const pkg of packages) {
      const manifestPath = resolve(clueRoot, pkg, 'package.json');
      assert.equal(existsSync(manifestPath), true, `Manifest for ${pkg} must exist`);

      const content = JSON.parse(readFileSync(manifestPath, 'utf8'));
      assert.equal(content.name, `@clue/${pkg}`);
      assert.equal(content.type, 'module');
      assert.ok(content.exports, `${pkg} must define package.json exports`);
      assert.ok(content.exports['.'], `${pkg} must define root export`);
    }
  });

  it('verifies shared package does not depend on backend or frontend', () => {
    const sharedManifest = JSON.parse(
      readFileSync(resolve(clueRoot, 'shared', 'package.json'), 'utf8')
    );
    const deps = {
      ...(sharedManifest.dependencies ?? {}),
      ...(sharedManifest.devDependencies ?? {}),
    };

    assert.equal('@clue/backend' in deps, false, 'Shared must not depend on @clue/backend');
    assert.equal('@clue/frontend' in deps, false, 'Shared must not depend on @clue/frontend');
  });

  it('verifies frontend does not depend on backend internals and vice versa', () => {
    const frontendManifest = JSON.parse(
      readFileSync(resolve(clueRoot, 'frontend', 'package.json'), 'utf8')
    );
    const backendManifest = JSON.parse(
      readFileSync(resolve(clueRoot, 'backend', 'package.json'), 'utf8')
    );

    assert.equal(
      '@clue/backend' in (frontendManifest.dependencies ?? {}),
      false,
      'Frontend must not depend on backend'
    );
    assert.equal(
      '@clue/frontend' in (backendManifest.dependencies ?? {}),
      false,
      'Backend must not depend on frontend'
    );
  });

  it('verifies backend and frontend module metadata conform to shared schema', () => {
    const backendResult = moduleMetadataSchema.safeParse(BACKEND_MODULE_METADATA);
    assert.equal(backendResult.success, true);

    const frontendResult = moduleMetadataSchema.safeParse(FRONTEND_MODULE_METADATA);
    assert.equal(frontendResult.success, true);
  });

  it('verifies backend runtime satisfies lifecycle and health contracts', async () => {
    const backend = new BackendRuntime();
    assert.equal(backend.getState(), 'uninitialized');

    await backend.init();
    assert.equal(backend.getState(), 'initialized');

    await backend.start();
    assert.equal(backend.getState(), 'running');

    const health = await backend.check();
    assert.equal(health.status, 'healthy');
    assert.ok(health.components.backend);

    await backend.stop();
    assert.equal(backend.getState(), 'stopped');
  });

  it('verifies frontend runtime satisfies lifecycle and health contracts', async () => {
    const frontend = new FrontendRuntime();
    assert.equal(frontend.getState(), 'uninitialized');

    await frontend.init();
    assert.equal(frontend.getState(), 'initialized');

    await frontend.start();
    assert.equal(frontend.getState(), 'running');

    const health = await frontend.check();
    assert.equal(health.status, 'healthy');
    assert.ok(health.components.frontend);

    await frontend.stop();
    assert.equal(frontend.getState(), 'stopped');
  });
});
