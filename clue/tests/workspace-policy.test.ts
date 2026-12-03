/**
 * Regression tests for the workspace toolchain policy:
 * - the composition root declares every @clue workspace package it imports;
 * - every TypeScript project keeps the full strict configuration;
 * - production and test compilation are separate projects;
 * - the Node.js version policy is stated once and consistently.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const clueRoot = resolve(__dirname, '..');
const repoRoot = resolve(clueRoot, '..');

interface PackageManifest {
  readonly dependencies?: Record<string, string>;
  readonly engines?: { readonly node?: string };
  readonly scripts?: Record<string, string>;
}

interface Lockfile {
  readonly packages: Record<
    string,
    { readonly dependencies?: Record<string, string>; readonly link?: boolean; readonly resolved?: string }
  >;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function parseProject(project: string): ts.ParsedCommandLine {
  const configErrors: string[] = [];
  const host: ts.ParseConfigFileHost = {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      configErrors.push(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    },
  };

  const parsed = ts.getParsedCommandLineOfConfigFile(resolve(clueRoot, project), {}, host);
  assert.ok(parsed, `${project} must parse`);
  assert.deepEqual(configErrors, [], `${project} must not have unrecoverable config errors`);
  assert.deepEqual(
    parsed.errors.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')),
    [],
    `${project} must not have config errors`
  );
  return parsed;
}

describe('Workspace toolchain policy', () => {
  it('declares every @clue workspace package imported by the composition root', () => {
    const manifest = readJson<PackageManifest>(resolve(clueRoot, 'package.json'));
    const lockfile = readJson<Lockfile>(resolve(clueRoot, 'package-lock.json'));
    const source = readFileSync(resolve(clueRoot, 'index.ts'), 'utf8');

    const imported = [...source.matchAll(/from '(@clue\/[a-z-]+)'/g)]
      .map((match) => match[1])
      .filter((name): name is string => name !== undefined);
    assert.ok(imported.length > 0, 'composition root must import workspace packages');

    for (const name of new Set(imported)) {
      const range = manifest.dependencies?.[name];
      assert.ok(range, `${name} must be declared in the root dependencies`);
      assert.equal(
        range.startsWith('workspace:'),
        false,
        `${name} must use an npm-compatible range (npm does not support the workspace: protocol)`
      );
      assert.equal(range, '*', `${name} must follow the workspace dependency convention`);

      const link = lockfile.packages[`node_modules/${name}`];
      assert.equal(link?.link, true, `${name} must resolve to the local workspace`);
      assert.equal(link?.resolved, name.replace('@clue/', ''));
    }

    assert.deepEqual(lockfile.packages['']?.dependencies, manifest.dependencies);
  });

  it('keeps strict TypeScript checking in every project', () => {
    const requiredOptions: ReadonlyArray<keyof ts.CompilerOptions> = [
      'strict',
      'noImplicitAny',
      'strictNullChecks',
      'strictFunctionTypes',
      'strictBindCallApply',
      'strictPropertyInitialization',
      'noImplicitThis',
      'alwaysStrict',
      'noUnusedLocals',
      'noUnusedParameters',
      'noImplicitReturns',
      'noFallthroughCasesInSwitch',
      'noUncheckedIndexedAccess',
      'exactOptionalPropertyTypes',
      'forceConsistentCasingInFileNames',
      'esModuleInterop',
      'skipLibCheck',
    ];

    const projects = [
      'tsconfig.json',
      'shared/tsconfig.json',
      'backend/tsconfig.json',
      'frontend/tsconfig.json',
      'backend/tsconfig.test.json',
      'tsconfig.test.json',
    ];

    for (const project of projects) {
      const parsed = parseProject(project);
      for (const option of requiredOptions) {
        assert.equal(parsed.options[option], true, `${project}: ${option} must stay enabled`);
      }
    }
  });

  it('compiles backend tests in a project separate from production sources', () => {
    const production = parseProject('backend/tsconfig.json');
    const tests = parseProject('backend/tsconfig.test.json');

    assert.ok(production.fileNames.length > 0);
    assert.equal(
      production.fileNames.some((file) => file.includes('/src/tests/')),
      false,
      'the production project must not compile backend tests'
    );

    assert.ok(tests.fileNames.length > 0);
    assert.equal(
      tests.fileNames.every((file) => file.includes('/src/tests/')),
      true,
      'the test project must compile only backend tests'
    );

    assert.equal(production.options.declaration, true, 'production declarations must stay enabled');
    assert.equal(production.options.composite, true, 'project references must stay enabled');
    assert.deepEqual(
      production.projectReferences?.map((reference) => reference.path),
      [resolve(clueRoot, 'shared')]
    );
  });

  it('states one Node.js version policy across engines, .nvmrc, and CI', () => {
    const manifest = readJson<PackageManifest>(resolve(clueRoot, 'package.json'));
    const range = manifest.engines?.node;
    assert.ok(range, 'the root package.json must declare engines.node');

    const match = /^>=(\d+)\.(\d+)\.(\d+) <(\d+)$/.exec(range);
    assert.ok(match, `engines.node must be an explicit range, received "${range}"`);
    const [, majorText = '', minorText = '', patchText = '', upperMajorText = ''] = match;
    const major = Number(majorText);
    const minor = Number(minorText);
    const patch = Number(patchText);

    assert.equal(Number(upperMajorText), major + 1, 'engines.node must stay within one major line');

    // `npm test` runs TypeScript test files through Node's native type stripping,
    // which is enabled by default from Node.js 22.18.0.
    assert.ok(
      major > 22 || (major === 22 && (minor > 18 || (minor === 18 && patch >= 0))),
      `engines.node must require at least Node.js 22.18.0, received "${range}"`
    );

    // .nvmrc pins the minimum supported release, not just the major line, so a
    // clean checkout and CI both run on the oldest version the workspace claims
    // to support.
    const nvmrc = readFileSync(resolve(clueRoot, '.nvmrc'), 'utf8').trim();
    assert.equal(nvmrc, `${major}.${minor}.${patch}`, '.nvmrc must pin the minimum engines.node version');

    const ci = readFileSync(resolve(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');
    assert.match(
      ci,
      /node-version-file:\s*clue\/\.nvmrc/,
      'CI must read the Node.js version from .nvmrc'
    );
    assert.equal(/node-version:\s*['"]?([^\s'"]+)['"]?/.test(ci), false, 'CI must not pin a version inline');

    assert.equal(manifest.scripts?.['dev'], 'tsx index.ts');
  });
});
