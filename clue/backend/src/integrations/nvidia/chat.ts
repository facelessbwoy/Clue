import { z } from 'zod';
import type { ProviderChatRequest, ProviderChatResponse, ProviderChatStreamEvent, ProviderUsage } from '../../providers/types.js';
import type { NimConfig } from './config.js';
import { DEFAULT_TIMEOUT_MS, requestScope } from './http.js';

const requestSchema = z.object({
  modelId: z.string().min(1), messages: z.array(z.object({ role: z.enum(['system', 'user', 'assistant']), content: z.string() }).strict()).min(1),
  temperature: z.number().min(0).max(2).optional(), topP: z.number().min(0).max(1).optional(),
  maxOutputTokens: z.number().int().positive().safe().optional(), enableThinking: z.boolean().optional(),
  reasoningBudget: z.number().int().nonnegative().safe().optional(), timeoutMs: z.number().int().min(1).max(600_000).optional(),
  signal: z.custom<AbortSignal>((x) => x === undefined || x instanceof AbortSignal).optional(),
}).strict();

function body(config: NimConfig, request: ProviderChatRequest, stream: boolean): Record<string, unknown> {
  const parsed = requestSchema.safeParse(request);
  if (!parsed.success) throw { code: 'INVALID_REQUEST' };
  const r = parsed.data; const allowed = config.modelOptions[r.modelId];
  if ((r.enableThinking !== undefined && allowed?.enableThinking !== true) || (r.reasoningBudget !== undefined && allowed?.reasoningBudget !== true)) throw { code: 'INVALID_REQUEST' };
  return { model: r.modelId, messages: r.messages, stream,
    ...(r.temperature !== undefined ? { temperature: r.temperature } : {}), ...(r.topP !== undefined ? { top_p: r.topP } : {}),
    ...(r.maxOutputTokens !== undefined ? { max_tokens: r.maxOutputTokens } : {}),
    ...(r.enableThinking !== undefined ? { chat_template_kwargs: { enable_thinking: r.enableThinking } } : {}),
    ...(r.reasoningBudget !== undefined ? { reasoning_budget: r.reasoningBudget } : {}) };
}
function usage(value: unknown): ProviderUsage | undefined {
  const schema = z.object({ prompt_tokens: z.number().int().nonnegative().safe().optional(), completion_tokens: z.number().int().nonnegative().safe().optional(), total_tokens: z.number().int().nonnegative().safe().optional() }).passthrough();
  if (value === undefined || value === null) return undefined;
  const p = schema.safeParse(value); if (!p.success) throw { code: 'INVALID_RESPONSE' };
  return { ...(p.data.prompt_tokens !== undefined ? { inputTokens: p.data.prompt_tokens } : {}), ...(p.data.completion_tokens !== undefined ? { outputTokens: p.data.completion_tokens } : {}), ...(p.data.total_tokens !== undefined ? { totalTokens: p.data.total_tokens } : {}) };
}
const completionSchema = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string().nullable(), reasoning_content: z.string().nullable().optional() }).passthrough() }).passthrough()).min(1), usage: z.unknown().optional() }).passthrough();
const chunkSchema = z.object({ choices: z.array(z.object({ delta: z.object({ content: z.string().nullable().optional(), reasoning_content: z.string().nullable().optional() }).passthrough() }).passthrough()), usage: z.unknown().optional() }).passthrough();

async function post(config: NimConfig, requestBody: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
  const response = await fetch(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST', headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify(requestBody), signal, redirect: 'error',
  });
  if (!response.ok) throw { status: response.status };
  return response;
}
export async function completeChat(config: NimConfig, request: ProviderChatRequest): Promise<ProviderChatResponse> {
  const payload = body(config, request, false);
  const scope = requestScope(request.timeoutMs ?? DEFAULT_TIMEOUT_MS, request.signal);
  try {
    const response = await post(config, payload, scope.signal);
    let data: unknown; try { data = await response.json(); } catch { throw { code: 'INVALID_RESPONSE' }; }
    const parsed = completionSchema.safeParse(data); if (!parsed.success) throw { code: 'INVALID_RESPONSE' };
    const message = parsed.data.choices[0]!.message; const tokens = usage(parsed.data.usage);
    return { content: message.content ?? '', ...(message.reasoning_content ? { reasoning: message.reasoning_content } : {}), ...(tokens ? { usage: tokens } : {}) };
  } catch (error) { if (scope.signal.aborted) throw scope.failure(); throw error; }
  finally { scope.close(); }
}

/** UTF-8 and SSE line boundaries may split across chunks; require explicit [DONE]. */
export async function* streamChat(config: NimConfig, request: ProviderChatRequest): AsyncIterable<ProviderChatStreamEvent> {
  const payload = body(config, request, true);
  const scope = requestScope(request.timeoutMs ?? DEFAULT_TIMEOUT_MS, request.signal);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let done = false;
  try {
    const response = await post(config, payload, scope.signal);
    if (!response.body) throw { code: 'INVALID_RESPONSE' };
    reader = response.body.getReader();
    const decoder = new TextDecoder(); let buffer = ''; let data: string[] = []; let dataSize = 0;
    const event = (lines: string[]): ProviderChatStreamEvent[] => {
      if (!lines.length) return [];
      const text = lines.join('\n'); if (text === '[DONE]') { done = true; return []; }
      let json: unknown; try { json = JSON.parse(text); } catch { throw { code: 'INVALID_RESPONSE' }; }
      const parsed = chunkSchema.safeParse(json); if (!parsed.success) throw { code: 'INVALID_RESPONSE' };
      const events: ProviderChatStreamEvent[] = [];
      for (const choice of parsed.data.choices) {
        if (choice.delta.reasoning_content) events.push({ type: 'reasoning', text: choice.delta.reasoning_content });
        if (choice.delta.content) events.push({ type: 'text', text: choice.delta.content });
      }
      const tokens = usage(parsed.data.usage); if (tokens) events.push({ type: 'usage', usage: tokens });
      return events;
    };
    while (!done) {
      const part = await reader.read(); buffer += decoder.decode(part.value, { stream: !part.done });
      // A lone CR at the end may be the first half of CRLF.
      let match: RegExpExecArray | null;
      while ((match = /\r\n|\n|\r(?!$)/.exec(buffer))) {
        const line = buffer.slice(0, match.index); buffer = buffer.slice(match.index + match[0].length);
        if (!line) { for (const item of event(data)) yield item; data = []; dataSize = 0; if (done) break; }
        else if (line.startsWith('data:')) { dataSize += line.length; if (dataSize > 1_000_000) throw { code: 'INVALID_RESPONSE' }; data.push(line.slice(5).replace(/^ /, '')); }
      }
      if (part.done) {
        if (buffer.endsWith('\r')) buffer = buffer.slice(0, -1);
        if (buffer.startsWith('data:')) data.push(buffer.slice(5).replace(/^ /, ''));
        if (data.length) for (const item of event(data)) yield item;
        break;
      }
      if (buffer.length > 1_000_000) throw { code: 'INVALID_RESPONSE' };
    }
    if (!done) throw { code: 'INVALID_RESPONSE' };
  } catch (error) { if (scope.signal.aborted) throw scope.failure(); throw error; }
  finally { if (reader) { try { await reader.cancel(); } catch { /* cleanup */ } reader.releaseLock(); } scope.close(); }
}
