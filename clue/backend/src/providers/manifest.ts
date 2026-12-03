import { realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { semverRegex } from '@clue/shared';
import { parseDocument } from 'yaml';
import { z } from 'zod';
import { ProviderError } from './errors.js';
import { modelCapabilitiesSchema, type ProviderMetadata } from './types.js';

const localPath = z.string().min(1).refine((value) => {
  // Portable POSIX manifest syntax; disallow traversal even if normalization would stay inside.
  const parts = value.split('/');
  return value.startsWith('./') && !value.includes('\\') && !value.includes('\0') &&
    parts.slice(1).every((part) => part !== '' && part !== '.' && part !== '..');
}, 'Must be a ./ relative path without traversal or empty segments');

const logoSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('url'), value: z.string().url().refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password;
    } catch { return false; }
  }, 'Logo URL must be HTTPS without credentials') }).strict(),
  z.object({ type: z.literal('asset'), value: localPath.refine((value) =>
    value.startsWith('./assets/') && /\.(svg|png|webp|jpe?g|ico)$/i.test(value),
    'Logo asset must be in ./assets/ with an SVG, PNG, WebP, JPEG, or ICO extension') }).strict(),
]);

export const providerManifestSchema = z.object({
  id: z.string().regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/, 'Invalid provider id'),
  name: z.string().trim().min(1),
  version: z.string().regex(semverRegex, 'Invalid semantic version'),
  description: z.string().trim().min(1).optional(),
  logo: logoSchema.optional(),
  entry: localPath,
  /** Only these environment variables are visible to this provider's config resolver. */
  configEnv: z.array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/)).max(64)
    .refine((keys) => new Set(keys).size === keys.length, 'Environment keys must be unique').optional(),
  capabilities: modelCapabilitiesSchema,
  authentication: z.object({
    type: z.enum(['none', 'apiKey', 'oauth2', 'custom']),
    description: z.string().trim().min(1).optional(),
  }).strict(),
}).strict();
export type ProviderManifest = z.infer<typeof providerManifestSchema>;

function isWithin(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/** Validate physical containment as well as lexical path. Local logo must already exist. */
function validateAsset(directory: string, path: string): void {
  try {
    const root = realpathSync(directory);
    const assets = realpathSync(resolve(root, 'assets'));
    const target = realpathSync(resolve(root, path));
    if (assets !== resolve(root, 'assets') || !isWithin(root, assets) || !isWithin(assets, target) || !statSync(target).isFile()) {
      throw new Error('Asset resolves outside the provider assets directory or is not a file');
    }
    // A symlink must not hide a different file type behind a permitted extension.
    if (!/\.(svg|png|webp|jpe?g|ico)$/i.test(extname(target))) {
      throw new Error('Resolved asset must have an image extension');
    }
  } catch (cause) {
    throw new ProviderError({ kind: 'invalid_manifest', field: 'logo', cause });
  }
}

/** Parse an untrusted YAML manifest; never fetch URLs or load provider code. */
export function parseProviderManifest(yaml: string, providerDirectory: string): ProviderManifest {
  let raw: unknown;
  try {
    const document = parseDocument(yaml, { uniqueKeys: true, strict: true });
    if (document.errors.length || document.warnings.length) throw new Error('Invalid YAML document');
    raw = document.toJS({ maxAliasCount: 0 });
  } catch (cause) {
    throw new ProviderError({ kind: 'invalid_manifest', message: 'Invalid provider manifest YAML', cause });
  }
  const result = providerManifestSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
    throw new ProviderError({ kind: 'invalid_manifest', ...(issues.some((issue) => issue.path === 'logo' || issue.path.startsWith('logo.')) ? { field: 'logo' as const } : {}) });
  }
  if (result.data.logo?.type === 'asset') validateAsset(providerDirectory, result.data.logo.value);
  return result.data;
}

/** Strip the executable entry from the safe, serializable catalog view. */
export function providerMetadataFromManifest(manifest: ProviderManifest): ProviderMetadata {
  const { id, name, version, description, logo, capabilities, authentication } = manifest;
  return { id, name, version, ...(description !== undefined ? { description } : {}),
    ...(logo !== undefined ? { logo } : {}), capabilities, authentication };
}

/** Return only manifest-authorized environment values to one provider package. */
export function providerEnvironmentFromManifest(
  source: Readonly<NodeJS.ProcessEnv>,
  provider: Pick<ProviderManifest, 'configEnv'>
): Readonly<NodeJS.ProcessEnv> {
  const selected: NodeJS.ProcessEnv = {};
  for (const key of provider.configEnv ?? []) {
    const value = source[key];
    if (value !== undefined) selected[key] = value;
  }
  return Object.freeze(selected);
}
