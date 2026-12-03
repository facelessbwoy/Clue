#!/usr/bin/env node
/**
 * Build verification: the @clue/shared public type declarations must exist.
 *
 * `tsc -b` decides that a project is up to date from its `tsconfig.tsbuildinfo`
 * without checking that emitted output files are still present. A stale
 * build-info file can therefore turn the shared build into a silent no-op and
 * leave every dependent project unable to resolve `@clue/shared`. This check
 * turns that failure mode into an explicit, actionable build error.
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const declarationFile = new URL('../shared/dist/index.d.ts', import.meta.url);
const declarationPath = fileURLToPath(declarationFile);

if (!existsSync(declarationPath)) {
  console.error(
    '[clue] Build verification failed: shared/dist/index.d.ts was not generated.\n' +
      '[clue] The @clue/shared declarations must exist before dependent projects compile.\n' +
      '[clue] If a stale tsconfig.tsbuildinfo is present, run "npm run clean" and build again.'
  );
  process.exit(1);
}

console.log('[clue] Verified shared declarations: shared/dist/index.d.ts');
