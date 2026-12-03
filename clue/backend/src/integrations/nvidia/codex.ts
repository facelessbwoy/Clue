import { randomUUID } from 'node:crypto';
import type { ProviderCodexCompatibilityDescriptor } from '../../api/provider-compatibility.contracts.js';
import type { NimConfig } from './config.js';

/** Compatibility remains unverified until live pinned-Codex conformance passes. */
export function nimCodexCompatibility(modelId: string): ProviderCodexCompatibilityDescriptor {
  return {
    provider: { providerId: 'nvidia', displayName: 'NVIDIA NIM' },
    model: { modelId },
    tier: 'clue_connectable_only',
    codexUsable: false,
    verified: false,
    reason: 'The local Responses gateway is implemented; live Codex protocol and tool-round-trip conformance has not yet passed.',
  };
}

type JsonRecord = Record<string, unknown>;
type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_call_id?: string;
  tool_calls?: JsonRecord[];
};

function record(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : undefined;
}

function textContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.map((part) => {
    const item = record(part);
    if (!item) return '';
    if (typeof item.text === 'string') return item.text;
    if (typeof item.input_text === 'string') return item.input_text;
    return '';
  }).join('');
}

function mapInput(input: unknown, instructions?: string): ChatMessage[] {
  const messages: ChatMessage[] = [];
  if (instructions) messages.push({ role: 'system', content: instructions });
  if (typeof input === 'string') {
    messages.push({ role: 'user', content: input });
    return messages;
  }
  if (!Array.isArray(input)) throw new Error('Unsupported Responses input.');
  for (const raw of input) {
    const item = record(raw);
    if (!item) throw new Error('Invalid Responses input item.');
    const type = typeof item.type === 'string' ? item.type : 'message';
    if (type === 'function_call_output') {
      if (typeof item.call_id !== 'string') throw new Error('Invalid function output.');
      messages.push({ role: 'tool', tool_call_id: item.call_id, content: textContent(item.output) });
      continue;
    }
    if (type === 'function_call') {
      if (typeof item.call_id !== 'string' || typeof item.name !== 'string') throw new Error('Invalid function call.');
      messages.push({
        role: 'assistant',
        content: '',
        tool_calls: [{
          id: item.call_id,
          type: 'function',
          function: {
            name: item.name,
            arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}),
          },
        }],
      });
      continue;
    }
    if (type !== 'message') throw new Error('Unsupported Responses input item type.');
    const role = item.role;
    if (role !== 'system' && role !== 'developer' && role !== 'user' && role !== 'assistant') {
      throw new Error('Unsupported Responses message role.');
    }
    messages.push({ role: role === 'developer' ? 'system' : role, content: textContent(item.content) });
  }
  if (!messages.length) throw new Error('Responses input must not be empty.');
  return messages;
}

function mapTools(value: unknown): JsonRecord[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('Invalid Responses tools.');
  return value.map((raw) => {
    const tool = record(raw);
    if (!tool || tool.type !== 'function' || typeof tool.name !== 'string' || !tool.name) {
      throw new Error('Unsupported Responses tool.');
    }
    return {
      type: 'function',
      function: {
        name: tool.name,
        ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
        parameters: record(tool.parameters) ?? { type: 'object', properties: {} },
        ...(typeof tool.strict === 'boolean' ? { strict: tool.strict } : {}),
      },
    };
  });
}

function mapUsage(value: unknown): JsonRecord {
  const usage = record(value) ?? {};
  const input = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : 0;
  const output = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0;
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: typeof usage.total_tokens === 'number' ? usage.total_tokens : input + output,
  };
}

/** Translate Codex Responses requests into NVIDIA NIM Chat Completions. */
export async function createNimCodexResponse(
  config: NimConfig,
  request: unknown,
  signal?: AbortSignal,
): Promise<JsonRecord> {
  const body = record(request);
  if (!body || typeof body.model !== 'string') throw new Error('Invalid Responses request.');
  const messages = mapInput(body.input, typeof body.instructions === 'string' ? body.instructions : undefined);
  const tools = mapTools(body.tools);
  const payload: JsonRecord = {
    model: body.model,
    messages,
    stream: false,
    ...(tools?.length ? { tools, tool_choice: body.tool_choice ?? 'auto' } : {}),
    ...(typeof body.temperature === 'number' ? { temperature: body.temperature } : {}),
    ...(typeof body.top_p === 'number' ? { top_p: body.top_p } : {}),
    ...(typeof body.max_output_tokens === 'number' ? { max_tokens: body.max_output_tokens } : {}),
  };
  const response = await fetch(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
    signal,
    redirect: 'error',
  });
  if (!response.ok) throw { status: response.status };
  let raw: unknown;
  try { raw = await response.json(); } catch { throw { code: 'INVALID_RESPONSE' }; }
  const result = record(raw);
  const choices = Array.isArray(result?.choices) ? result.choices : [];
  const choice = record(choices[0]);
  const message = record(choice?.message);
  if (!message) throw { code: 'INVALID_RESPONSE' };

  const output: JsonRecord[] = [];
  const content = typeof message.content === 'string' ? message.content : '';
  if (content) {
    output.push({
      id: `msg_${randomUUID()}`,
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text: content, annotations: [] }],
    });
  }
  if (Array.isArray(message.tool_calls)) {
    for (const rawCall of message.tool_calls) {
      const call = record(rawCall);
      const fn = record(call?.function);
      if (typeof call?.id !== 'string' || typeof fn?.name !== 'string') {
        throw { code: 'INVALID_RESPONSE' };
      }
      output.push({
        id: `fc_${call.id}`,
        type: 'function_call',
        status: 'completed',
        call_id: call.id,
        name: fn.name,
        arguments: typeof fn.arguments === 'string' ? fn.arguments : '{}',
      });
    }
  }

  const id = `resp_${randomUUID()}`;
  return {
    id,
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    status: 'completed',
    error: null,
    incomplete_details: null,
    model: body.model,
    output,
    output_text: content,
    parallel_tool_calls: true,
    tool_choice: body.tool_choice ?? 'auto',
    tools: body.tools ?? [],
    usage: mapUsage(result?.usage),
  };
}
