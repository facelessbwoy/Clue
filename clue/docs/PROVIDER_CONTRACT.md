# Provider runtime — Phases 6.1–6.2

`@clue/backend` exports the provider contract in `src/providers/`. `IProvider` is a
backend runtime implementation, separate from serializable `ProviderMetadata`. It
validates backend-only configuration, initializes with an `ILogger`, lists and
looks up normalized `ProviderModel`s, and disposes. Implementations should return
safe validation messages; never put secrets or raw provider responses in metadata,
errors or logs. The runtime wraps plugin operations and normalizes failures into
`ProviderError`, a structured `ClueError`. The registry stores wrapped instances,
not provider credentials.

Model capabilities (`textGeneration`, `vision`, `toolCalling`, `streaming`,
`reasoning`) are optional booleans: `true` or `false` is a verified assertion;
omitted means unknown. Model limits `contextWindow` and `maxOutputTokens` are
optional positive integers. Manifest capabilities are provider-level claims, not
proof that every model has them. Catalog models must have their own capabilities.

## Manifest

A provider directory contains its YAML manifest, implementation entry,
and optional `assets/`. The loader provides the directory to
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

## Discovery and implementation

The application host starts `ProviderRuntime` and disposes it on shutdown. By
default it scans `backend/providers/` (which may be absent); `providerDirectory`
in `BootstrapOptions` or `directory` in `ProviderRuntimeOptions` overrides the
root. Each immediate subdirectory must contain exactly one `.yml` or `.yaml`
manifest. Directories are processed in sorted order; one bad provider does not
block others. Duplicate IDs are rejected without replacing the first provider.
`discover()`, `load()`, `start()`, `get()`, `list()`, `isAvailable()`,
`unregister()`, `listStatuses()`, and `dispose()` are available internally.
The registry contract is implemented by `InMemoryProviderRegistry`; `load()`
performs validation and registration, and reads return copies or wrapped handles.

A provider folder has the following shape (see the runnable **test fixture**
[`backend/test-fixtures/providers/acme`](../backend/test-fixtures/providers/acme)):

```text
backend/providers/acme/
  acme.yml
  package.json                 # { "type": "module" } for .js ESM
  base.js                      # manifest entry; exports createProvider, resolveConfig
  config.js                    # imported by base.js
  models.js                    # imported by base.js
  helpers/errors.js            # exports classifyError
  assets/logo.svg              # optional
```

The entry is a compiled `.js` or `.mjs` file; TypeScript implementations must
be built before loading. `createProvider(metadata)` returns an `IProvider` and
`resolveConfig(env)` returns its backend-only configuration. The instance must
retain metadata equal to the validated manifest metadata. `validateConfig`
runs before initialization. For example, Acme maps `env.ACME_API_KEY` in its
own `config.js`; there is no list of provider IDs or credentials in core.
Manifest data must not contain credentials, even in descriptions or logo URLs.
The environment snapshot goes only to the provider config resolver; config is
never put into runtime metadata, statuses or logs. Providers receive a no-op
logger at this boundary to avoid accidentally logging native payloads. Runtime
handles returned by `get()` expose metadata and model operations; initialization
and configuration are reserved to the runtime.

The lifecycle records `DISCOVERED → MANIFEST_VALIDATED → MODULE_LOADED →
CONFIG_VALIDATED → INITIALIZED → REGISTERED → AVAILABLE`; failures record
`FAILED` and the prior stage, and disposal records `DISPOSED`. Initialization
failures trigger best-effort disposal, shutdown disposes registered providers,
and repeated shutdown is safe. Metadata and model results are detached from
registry state. A missing provider root is treated as an empty installation.

## Error boundary and security

Every provider supplies `helpers/errors.js` with a synchronous
`classifyError(error)` returning one of `PROVIDER_AUTH_ERROR`,
`PROVIDER_CONFIG_ERROR`, `PROVIDER_RATE_LIMIT`, `PROVIDER_UNAVAILABLE`,
`PROVIDER_MODEL_ERROR`, `PROVIDER_REQUEST_ERROR`, `PROVIDER_TIMEOUT`,
`PROVIDER_RESPONSE_ERROR`, or `PROVIDER_UNKNOWN_ERROR`. Adapters interpret
structured status, provider codes and network/timeout indicators for their own
provider; they must not return native messages, headers or bodies. Unknown or
throwing adapters fail closed. Core owns fixed messages, categories, retryability
and recovery; `ProviderError.toSerializable()` ignores arbitrary input messages,
details and causes. It only preserves validated provider IDs and UUID correlation
IDs. Callers may pass a correlation ID in the optional model-operation context;
it is preserved on a normalized error if it is a UUID. No native errors are sent
to the runtime logger. `ClueError` behavior for
other subsystems remains unchanged.

Manifest and entry paths are validated before code import. Local logo containment
is checked again when a manifest is loaded, but no asset-serving route exists. Any
future asset read must revalidate containment at open time and prevent symlink
races; manifest validation alone does not authorize later serving. Provider code
runs with the backend's process privileges and can access the environment and
filesystem; this is **not a sandbox**. Install only trusted provider packages.
The error/logging guarantees apply at CLUE's runtime boundaries, not to a plugin
that deliberately bypasses them. No hot reload is included. The NVIDIA provider supports live API calls; see [NVIDIA NIM](NVIDIA_NIM.md).

## Deferred boundaries

Google integration, provider switching, frontend display, asset serving and verified
Codex compatibility resolution remain future work. NVIDIA NIM discovery is
implemented conservatively and its hosted Codex protocol compatibility is unverified. Codex remains the sole orchestrator. Chat Completions compatibility is not
Codex compatibility; later explicit classification can use the existing
backend-internal `provider-compatibility.contracts.ts` tiers (direct, verified
gateway, CLUE-only, unsupported). No classification is inferred here.
