# Provider contract — Phase 6.1

`@clue/backend` exports the provider contract in `src/providers/`. `IProvider` is a
backend runtime implementation, separate from serializable `ProviderMetadata`. It
validates backend-only configuration, initializes with an `ILogger`, lists and
looks up normalized `ProviderModel`s, and disposes. Implementations should return
safe validation messages and throw `ProviderError` (a structured `ClueError`);
never put secrets or raw provider responses in metadata, errors or logs. Contract
interfaces for a registry and loader exist, but no registry or loader is installed.

Model capabilities (`textGeneration`, `vision`, `toolCalling`, `streaming`,
`reasoning`) are optional booleans: `true` or `false` is a verified assertion;
omitted means unknown. Model limits `contextWindow` and `maxOutputTokens` are
optional positive integers. Manifest capabilities are provider-level claims, not
proof that every model has them. Catalog models must have their own capabilities.

## Manifest

A future provider directory contains its YAML manifest, implementation entry,
and optional `assets/`. The loader will provide the directory to
`parseProviderManifest(yaml, directory)`: this validates YAML and schema and
checks local assets. Use this function, not the schema alone, for untrusted
manifests. All fields other than `description` and `logo` are required:

```yaml
id: sample
name: Sample Provider
version: 1.0.0
entry: ./index.js
capabilities:
  textGeneration: true
authentication:
  type: apiKey
  description: Supply a credential via backend configuration
logo:
  type: url
  value: https://example.com/favicon.ico
```

`id` uses lowercase ASCII letters and digits with single `.`, `_` or `-`
separators; version follows the shared semantic-version validator. `entry` is
a `./`-relative POSIX path without `..`, empty segments or backslashes. The
manifest carries authentication *description*, never credentials. Supported
authentication types are `none`, `apiKey`, `oauth2`, and `custom`.

A logo can instead be `type: asset`, `value: ./assets/logo.svg`. Only HTTPS
URLs without embedded credentials and existing local SVG, PNG, WebP, JPEG or
ICO files are accepted. No remote fetch occurs. Paths must use `./assets/` and
cannot contain traversal, empty segments, backslashes or absolute paths. Both
the assets directory and target are resolved through the filesystem: symlinks
at the assets directory itself, or targets that escape it, missing assets,
and non-files are rejected. A missing **logo field** is allowed. Normalized
metadata preserves source type and relative value, not file contents or absolute
paths. These are references, not frontend URLs. A future image-serving component
must revalidate containment at open time and defend against symlink/TOCTOU races;
manifest validation is not authorization to serve a file indefinitely.

[`provider-examples/google.yml`](provider-examples/google.yml) and
[`provider-examples/nim.yml`](provider-examples/nim.yml) illustrate possible
manifests only; they are **not integrations**. The latter's logo is illustrative
and needs a real local file before parsing.

## Deferred boundaries

Directory scanning, executable entry resolution/loading, registry lifecycle,
credential handling, real model discovery, provider switching, frontend display
and asset serving are future milestones. A third provider will use the same
contract and its own directory; no provider-specific registration is defined
here. Codex remains the sole orchestrator. Chat Completions compatibility is not
Codex compatibility; later explicit classification can use the existing
backend-internal `provider-compatibility.contracts.ts` tiers (direct, verified
gateway, CLUE-only, unsupported). No classification or resolution is inferred
or implemented here.
