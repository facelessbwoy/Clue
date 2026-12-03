#!/usr/bin/env node
/**
 * Codex protocol conformance CLI.
 *
 * Usage:
 *   npm --workspace=@clue/backend run codex:check-conformance
 *   node backend/dist/protocol/codex-conformance-cli.js --schema-dir <dir> [--json]
 *
 * Exit codes: 0 = conformant, 1 = conformance or pinned-version failure, 2 = usage or
 * artifact-loading error.
 *
 * This module is backend-internal and is not exported from `@clue/backend`.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PINNED_CODEX_CLI_VERSION } from '../api/codex-protocol.contracts.js';
import { formatConformanceReport, runCodexProtocolConformance } from './codex-conformance.js';
import { GeneratedSchemaLoadError } from './codex-conformance-generated.js';

/**
 * Finds the `@clue/backend` package root by walking up from this module, so the CLI works
 * both from `src/protocol` (via `tsx`) and from `dist/protocol` (via `node`).
 */
function findBackendRoot(startDirectory: string): string {
  let current = resolve(startDirectory);
  for (;;) {
    const manifestPath = join(current, 'package.json');
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { name?: unknown };
      if (manifest.name === '@clue/backend') {
        return current;
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      throw new Error(`Unable to locate the @clue/backend package root from ${startDirectory}`);
    }
    current = parent;
  }
}

const backendRoot = findBackendRoot(dirname(fileURLToPath(import.meta.url)));
const defaultSchemaDir = join(backendRoot, 'protocol', 'codex', 'json-schema');

function usage(): string {
  return [
    'Usage: codex-conformance-cli [--schema-dir <dir>] [--json]',
    '',
    `Default schema directory: ${defaultSchemaDir}`,
    'Generate it with: npm --workspace=@clue/backend run codex:generate-schemas',
  ].join('\n');
}

function readInstalledCodexVersion(): string | undefined {
  const candidates = [
    join(backendRoot, 'node_modules', '@openai', 'codex', 'package.json'),
    join(backendRoot, '..', 'node_modules', '@openai', 'codex', 'package.json'),
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      continue;
    }
    const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string') {
      return parsed.version;
    }
  }
  return undefined;
}

function main(argv: readonly string[]): number {
  let schemaDir = defaultSchemaDir;
  let json = false;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      console.log(usage());
      return 0;
    }
    if (argument === '--json') {
      json = true;
      continue;
    }
    if (argument === '--schema-dir') {
      const value = argv[index + 1];
      if (value === undefined) {
        console.error('--schema-dir requires a path');
        return 2;
      }
      schemaDir = resolve(value);
      index += 1;
      continue;
    }
    console.error(`Unknown argument: ${String(argument)}`);
    console.error(usage());
    return 2;
  }

  const installedVersion = readInstalledCodexVersion();
  if (installedVersion === undefined) {
    console.error(
      'Unable to locate the installed @openai/codex package; run "npm ci" in the clue workspace first.'
    );
    return 2;
  }
  if (installedVersion !== PINNED_CODEX_CLI_VERSION) {
    console.error(
      `Pinned @openai/codex version mismatch: installed ${installedVersion}, contracts pinned to ${PINNED_CODEX_CLI_VERSION}.`
    );
    return 1;
  }

  let report;
  try {
    report = runCodexProtocolConformance({ schemaDir });
  } catch (error) {
    if (error instanceof GeneratedSchemaLoadError) {
      console.error(error.message);
      return 2;
    }
    throw error;
  }

  console.log(json ? JSON.stringify(report, null, 2) : formatConformanceReport(report));
  return report.ok ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));
