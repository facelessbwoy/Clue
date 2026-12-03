import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { ClueError } from '@clue/shared';

/** Backend-only env; explicit test configuration bypasses file and process environment. */
export function providerEnvironment(
  explicit?: NodeJS.ProcessEnv,
  filePath = fileURLToPath(new URL('../../../.env', import.meta.url)),
  processEnvironment: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  if (explicit) return { ...explicit };
  let file: NodeJS.ProcessEnv = {};
  try { file = parseEnv(readFileSync(filePath, 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw ClueError.validation('Backend provider environment could not be loaded.');
  }
  return { ...file, ...processEnvironment };
}
