import { describe, it } from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { providerEnvironment } from '../app/bootstrap/provider-environment.js';
import assert from 'node:assert/strict';
import { ProviderRuntime, ProviderError } from '../providers/index.js';
import { resolveConfig, nimConfigSchema } from '../integrations/nvidia/config.js';
import { nimCodexCompatibility } from '../integrations/nvidia/codex.js';
import { providerCodexCompatibilitySchema } from '../api/provider-compatibility.contracts.js';

const key = 'test-secret-do-not-log';
const env = { NVIDIA_NIM_API_KEY: key, NVIDIA_NIM_MODEL_OPTIONS: JSON.stringify({ 'vendor/text': { enableThinking: true, reasoningBudget: true } }) };
const request = { modelId: 'vendor/text', messages: [{ role: 'user' as const, content: 'hello' }] };
const originalFetch = globalThis.fetch;
function response(value: unknown, status = 200): Response { return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } }); }
async function runtime(): Promise<ProviderRuntime> { const r = new ProviderRuntime({ env }); await r.start(); assert.equal(r.isAvailable('nvidia'), true, JSON.stringify(r.listStatuses())); return r; }
function safeError(error: unknown, code: string): boolean { assert.ok(error instanceof ProviderError); const text = JSON.stringify(error.toSerializable()); assert.equal(error.code, code); assert.equal(text.includes(key), false); assert.equal(text.includes('raw-private-body'), false); return true; }

describe('NVIDIA NIM', () => {
  it('loads a backend env file privately with process precedence and safe errors', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clue-nim-env-')); const path = join(dir, '.env');
    try {
      writeFileSync(path, `NVIDIA_NIM_API_KEY=${key}\nNVIDIA_NIM_BASE_URL=https://example.test/v1\n`);
      const loaded = providerEnvironment(undefined, path, { NVIDIA_NIM_BASE_URL: 'https://override.test/v1' });
      assert.equal(loaded.NVIDIA_NIM_API_KEY, key); assert.equal(loaded.NVIDIA_NIM_BASE_URL, 'https://override.test/v1');
      assert.deepEqual(providerEnvironment({ ONLY: 'explicit' }, path, { OTHER: 'process' }), { ONLY: 'explicit' });
      assert.deepEqual(providerEnvironment(undefined, join(dir, 'absent'), {}), {});
      assert.throws(() => providerEnvironment(undefined, dir, {}), (e: unknown) => { assert.equal(JSON.stringify(e).includes(key), false); return true; });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('validates secret, endpoint, model options, and defaults without exposing configuration', async () => {
    assert.equal(nimConfigSchema.safeParse(resolveConfig({})).success, false);
    assert.equal(nimConfigSchema.safeParse(resolveConfig({ NVIDIA_NIM_API_KEY: key, NVIDIA_NIM_BASE_URL: 'http://bad.example/v1' })).success, false);
    assert.equal(nimConfigSchema.safeParse(resolveConfig({ NVIDIA_NIM_API_KEY: key, NVIDIA_NIM_MODEL_OPTIONS: '{' })).success, false);
    const missing = new ProviderRuntime({ env: {} }); await missing.start();
    assert.equal(missing.isAvailable('nvidia'), false); assert.match(JSON.stringify(missing.listStatuses()), /CONFIGURATION/); assert.match(JSON.stringify(missing.listStatuses()), /credentials are missing or invalid/); await missing.dispose();
    const r = await runtime(); assert.equal(JSON.stringify(r).includes(key), false); await r.dispose();
  });
  it('discovers only exact catalog matches with explicit text-only modalities, caches and refreshes', async () => {
    let inventories = 0, searches = 0;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/models')) { inventories++; assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${key}`); return response({ data: ['text', 'multi', 'unknown', 'unmatched'].map((name) => ({ id: `vendor/${name}`, ...(name === 'text' ? { capabilities: { streaming: true, tool_calling: false } } : {}) })) }); }
      assert.equal(new Headers(init?.headers).has('authorization'), false);
      if (url.includes('/search/')) { searches++; return response({ resultTotal: 3, results: [{ groupValue: '_scored', resources: [] }, { groupValue: 'ENDPOINT', resources: ['text', 'multi', 'unknown'].map((name) => ({ orgName: 'qc69jvmznzxy', name, displayName: name, labels: [{ key: 'publisher', values: ['vendor'] }] })) }] }); }
      const name = url.split('/').pop()!;
      const out = name === 'multi' ? 'Text, Image' : name === 'unknown' ? '' : 'Text';
      return response({ artifact: { publisher: 'vendor', displayName: name, description: `| **Context Length** | 4096 tokens |\n| **Total Parameters** | 7B |\n- **Input Type(s):** Text\n- **Output Type(s):** ${out}\n`, shortDescription: 'example', labels: ['reasoning'], updatedDate: '2026-01-01T00:00:00Z' } });
    }) as typeof fetch;
    const r = await runtime(); try {
      const provider = r.get('nvidia')!;
      const [models, other] = await Promise.all([provider.listModels(), provider.listModels()]);
      assert.deepEqual(models, other); assert.equal(inventories, 1); assert.equal(searches, 2);
      assert.equal(models.length, 1); assert.equal(models[0]?.id, 'vendor/text'); assert.equal(models[0]?.limits?.contextWindow, 4096); assert.equal(models[0]?.parameters, '7B'); assert.equal(models[0]?.capabilities.reasoning, undefined); assert.equal(models[0]?.capabilities.streaming, true); assert.equal(models[0]?.capabilities.toolCalling, false);
      models[0]!.name = 'changed'; assert.equal((await provider.listModels())[0]?.name, 'text');
      await provider.listModels({ refresh: true }); assert.equal(inventories, 2);
      assert.equal((await provider.getModel('vendor/multi')), undefined);
      globalThis.fetch = (async () => response({ error: 'raw-private-body' }, 500)) as typeof fetch;
      await assert.rejects(provider.listModels({ refresh: true }), (e) => safeError(e, 'PROVIDER_UNAVAILABLE'));
    } finally { await r.dispose(); globalThis.fetch = originalFetch; }
  });
  it('searches beyond the public catalogue wildcard cap using documented inventory and NGC shapes', async () => {
    // Shape based on the public NGC endpoint and NVIDIA model card, not an authenticated live test.
    const model = 'nvidia/nemotron-3.5-lightning-30b-a3b';
    const resource = { resourceType: 'ENDPOINT', orgName: 'qc69jvmznzxy', name: 'nemotron-3.5-lightning-30b-a3b', displayName: 'nemotron-3.5-lightning-30b-a3b', labels: [{ key: 'publisher', values: ['nvidia'], unresolvedValues: ['nvidia'] }] };
    const searches: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/models')) return response({ object: 'list', data: [{ id: model, object: 'model', created: 735790403, owned_by: 'nvidia' }, { id: model, object: 'model', created: 735790403, owned_by: 'nvidia' }] });
      if (url.pathname.includes('/search/')) {
        const q = JSON.parse(url.searchParams.get('q')!) as { query: string }; searches.push(q.query);
        if (q.query === '*') {
          const capped = Array.from({ length: 100 }, (_, i) => ({ orgName: 'qc69jvmznzxy', name: `other-${i}`, displayName: `other-${i}`, labels: [{ key: 'publisher', values: ['nvidia'] }] }));
          return response({ resultTotal: 100, resultPageTotal: 1, results: [{ groupValue: '_scored', resources: capped.slice(0, 5) }, { groupValue: 'ENDPOINT', resources: capped }] });
        }
        return response({ resultTotal: 1, resultPageTotal: 1, results: [{ groupValue: '_scored', resources: [resource] }, { groupValue: 'ENDPOINT', resources: [resource] }] });
      }
      return response({ artifact: { name: resource.name, publisher: 'nvidia', displayName: resource.displayName, description: '| **Total Parameters** | 30B (3B active) |\n| **Context Length** | Up to 1M tokens |\n- **Input Type(s):** Text\n- **Output Type(s):** Text\n', shortDescription: 'Text generation model', updatedDate: '2026-08-11T12:16:36.092Z', labels: ['Text-to-Text'] } });
    }) as typeof fetch;
    const r = await runtime(); try {
      const models = await r.get('nvidia')!.listModels();
      assert.deepEqual(searches, ['*', 'nemotron-3.5-lightning-30b-a3b']);
      assert.equal(models.length, 1); assert.equal(models[0]?.id, model); assert.equal(models[0]?.providerId, 'nvidia');
      assert.deepEqual(models[0]?.inputModalities, ['text']); assert.deepEqual(models[0]?.outputModalities, ['text']);
      assert.equal(models[0]?.parameters, '30B (3B active)');
      assert.equal(models[0]?.capabilities.streaming, undefined);
      assert.equal(nimCodexCompatibility(model).provider.providerId, 'nvidia');
      assert.equal(r.get('nim'), undefined);
    } finally { await r.dispose(); globalThis.fetch = originalFetch; }
  });
  it('sends validated chat options and separates reasoning and usage', async () => {
    let payload: Record<string, unknown> = {};
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => { payload = JSON.parse(String(init?.body)); return response({ choices: [{ message: { content: 'answer', reasoning_content: 'thought' } }], usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } }); }) as typeof fetch;
    const r = await runtime(); try {
      const p = r.get('nvidia')!;
      assert.deepEqual(await p.completeChat!({ ...request, temperature: 1, topP: .95, maxOutputTokens: 16384, enableThinking: true, reasoningBudget: 16384 }), { content: 'answer', reasoning: 'thought', usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 } });
      assert.equal(payload.reasoning_budget, 16384); assert.deepEqual(payload.chat_template_kwargs, { enable_thinking: true });
      await assert.rejects(p.completeChat!({ ...request, modelId: 'other', enableThinking: true }), (e) => safeError(e, 'PROVIDER_REQUEST_ERROR'));
      await assert.rejects(p.completeChat!({ ...request, temperature: 5 }), (e) => safeError(e, 'PROVIDER_REQUEST_ERROR'));
      globalThis.fetch = (async () => response({ error: 'raw-private-body' }, 401)) as typeof fetch;
      await assert.rejects(p.completeChat!(request), (e) => safeError(e, 'PROVIDER_AUTH_ERROR'));
    } finally { await r.dispose(); globalThis.fetch = originalFetch; }
  });
  it('handles fragmented UTF-8 and SSE, reasoning, usage, and DONE', async () => {
    const data = 'data: {"choices":[{"delta":{"reasoning_content":"思"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"yes"}}]}\n\ndata: {"choices":[],"usage":{"total_tokens":3}}\n\ndata: [DONE]\n\n';
    const bytes = new TextEncoder().encode(data);
    globalThis.fetch = (async () => new Response(new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } }))) as typeof fetch;
    const r = await runtime(); try {
      const p = r.get('nvidia')!; const events = []; for await (const event of p.streamChat!(request)) events.push(event);
      assert.deepEqual(events, [{ type: 'reasoning', text: '思' }, { type: 'text', text: 'yes' }, { type: 'usage', usage: { totalTokens: 3 } }]);
      globalThis.fetch = (async () => new Response('data: {"choices":[]}\n\n')) as typeof fetch;
      await assert.rejects(async () => { for await (const _ of p.streamChat!(request)) { /* drain */ } }, (e) => safeError(e, 'PROVIDER_RESPONSE_ERROR'));
    } finally { await r.dispose(); globalThis.fetch = originalFetch; }
  });
  it('normalizes timeouts and cancellation and does not assume Codex compatibility', async () => {
    globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => new Promise((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(new Error(key)), { once: true }); if (init?.signal?.aborted) reject(new Error(key)); })) as typeof fetch;
    const r = await runtime(); try {
      const p = r.get('nvidia')!;
      await assert.rejects(p.completeChat!({ ...request, timeoutMs: 10 }), (e) => safeError(e, 'PROVIDER_TIMEOUT'));
      const controller = new AbortController(); controller.abort();
      await assert.rejects(p.completeChat!({ ...request, signal: controller.signal }), (e) => safeError(e, 'PROVIDER_REQUEST_ERROR'));
      const descriptor = nimCodexCompatibility('vendor/text'); assert.equal(providerCodexCompatibilitySchema.safeParse(descriptor).success, true); assert.equal(descriptor.codexUsable, false); assert.equal(descriptor.verified, false);
    } finally { await r.dispose(); globalThis.fetch = originalFetch; }
  });
});
