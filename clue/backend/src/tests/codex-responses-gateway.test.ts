import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { ProviderRuntime } from '../providers/runtime.js';
import { CodexResponsesGateway, codexResponsesGatewayArgs, codexResponsesGatewayEnvironment } from '../codex/responses-gateway.js';
import { buildCodexProcessEnvironment } from '../codex/app-server-client.js';

const originalFetch = globalThis.fetch;
const key = 'nim-secret-must-never-reach-codex';
const model = 'nvidia/test-text-model';
function nimResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
afterEach(() => { globalThis.fetch = originalFetch; });

describe('Codex NVIDIA Responses gateway', () => {
  it('keeps the NIM key inside the provider and exposes only a scoped gateway token to Codex', async () => {
    const runtime = new ProviderRuntime({ env: { NVIDIA_NIM_API_KEY: key } });
    await runtime.start();
    const gateway = new CodexResponsesGateway({ providers: runtime });
    try {
      const lease = await gateway.register('nvidia', model);
      const environment = buildCodexProcessEnvironment({
        NVIDIA_NIM_API_KEY: key,
        CLUE_CODEX_GATEWAY_AUTH: lease.token,
        OPENAI_API_KEY: 'ambient-openai-secret',
      }, '/tmp/codex-home');
      assert.equal(environment.CLUE_CODEX_GATEWAY_AUTH, lease.token);
      assert.equal(environment.NVIDIA_NIM_API_KEY, undefined);
      assert.equal(environment.OPENAI_API_KEY, undefined);
      assert.equal(JSON.stringify(codexResponsesGatewayArgs(lease)).includes(key), false);
      assert.equal(JSON.stringify(codexResponsesGatewayEnvironment(lease)).includes(key), false);
      assert.equal((await fetch(`${lease.baseUrl}/models`, { headers: { authorization: `Bearer ${lease.token}` } })).status, 200);
      assert.equal((await fetch(`${lease.baseUrl}/models`)).status, 401);
      lease.dispose();
      assert.equal((await fetch(`${lease.baseUrl}/models`, { headers: { authorization: `Bearer ${lease.token}` } })).status, 401);
    } finally {
      await gateway.stop();
      await runtime.dispose();
    }
  });

  it('maps Responses messages and function tools to NVIDIA Chat Completions and back', async () => {
    let sent: Record<string, unknown> = {};
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${key}`);
      sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return nimResponse({
        id: 'chatcmpl-test',
        choices: [{ message: {
          role: 'assistant',
          content: 'I will inspect the project.',
          tool_calls: [{ id: 'call_123', type: 'function', function: { name: 'read_file', arguments: '{"path":"README.md"}' } }],
        } }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
      });
    }) as typeof fetch;

    const runtime = new ProviderRuntime({ env: { NVIDIA_NIM_API_KEY: key } });
    await runtime.start();
    const gateway = new CodexResponsesGateway({ providers: runtime });
    try {
      const lease = await gateway.register('nvidia', model);
      const response = await fetch(`${lease.baseUrl}/responses`, {
        method: 'POST',
        headers: { authorization: `Bearer ${lease.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          instructions: 'Follow repository instructions.',
          input: [
            { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Read the README.' }] },
            { type: 'function_call_output', call_id: 'prior_call', output: 'File contents' },
          ],
          tools: [{ type: 'function', name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }],
          stream: false,
        }),
      });
      assert.equal(response.status, 200);
      const result = await response.json() as Record<string, unknown>;
      assert.equal(result.object, 'response');
      assert.equal(result.status, 'completed');
      const output = result.output as Array<Record<string, unknown>>;
      assert.equal(output[0]?.type, 'message');
      assert.equal(output[1]?.type, 'function_call');
      assert.equal(output[1]?.call_id, 'call_123');
      assert.equal(output[1]?.name, 'read_file');
      assert.deepEqual(sent.tools, [{ type: 'function', function: {
        name: 'read_file', description: 'Read a file',
        parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      } }]);
      const messages = sent.messages as Array<Record<string, unknown>>;
      assert.deepEqual(messages[0], { role: 'system', content: 'Follow repository instructions.' });
      assert.deepEqual(messages[1], { role: 'user', content: 'Read the README.' });
      assert.deepEqual(messages[2], { role: 'tool', tool_call_id: 'prior_call', content: 'File contents' });
      lease.dispose();
    } finally {
      await gateway.stop();
      await runtime.dispose();
    }
  });

  it('emits Responses SSE lifecycle events and rejects model or token mismatches', async () => {
    globalThis.fetch = (async () => nimResponse({
      choices: [{ message: { role: 'assistant', content: 'NIM response', tool_calls: [{ id: 'call_stream', type: 'function', function: { name: 'inspect', arguments: '{"target":"workspace"}' } }] } }],
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    })) as typeof fetch;
    const runtime = new ProviderRuntime({ env: { NVIDIA_NIM_API_KEY: key } });
    await runtime.start();
    const gateway = new CodexResponsesGateway({ providers: runtime });
    try {
      const lease = await gateway.register('nvidia', model);
      const invalidToken = await fetch(`${lease.baseUrl}/responses`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, input: 'hello' }),
      });
      assert.equal(invalidToken.status, 401);
      const wrongModel = await fetch(`${lease.baseUrl}/responses`, {
        method: 'POST', headers: { authorization: `Bearer ${lease.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'another-model', input: 'hello' }),
      });
      assert.equal(wrongModel.status, 400);
      const streamed = await fetch(`${lease.baseUrl}/responses`, {
        method: 'POST',
        headers: { authorization: `Bearer ${lease.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, input: 'hello', stream: true }),
      });
      assert.equal(streamed.status, 200);
      assert.match(streamed.headers.get('content-type') ?? '', /text\/event-stream/);
      const events = await streamed.text();
      assert.match(events, /event: response.created/);
      assert.match(events, /event: response.output_text.delta/);
      assert.match(events, /event: response.function_call_arguments.delta/);
      assert.match(events, /event: response.function_call_arguments.done/);
      assert.match(events, /event: response.completed/);
      assert.equal(events.includes(key), false);
      lease.dispose();
    } finally {
      await gateway.stop();
      await runtime.dispose();
    }
  });
});
