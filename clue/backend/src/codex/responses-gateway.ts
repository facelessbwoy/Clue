import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ProviderRuntime } from '../providers/runtime.js';
import type { IProvider } from '../providers/provider.js';
import { CodexAppServerClient } from './app-server-client.js';

interface GatewayRegistration { readonly token: string; readonly providerId: string; readonly modelId: string; }
export interface CodexResponsesGatewayOptions {
  readonly providers: ProviderRuntime;
  readonly host?: string;
  readonly port?: number;
  readonly maxBodyBytes?: number;
}
export interface CodexGatewayLease { readonly baseUrl: string; readonly token: string; readonly model: string; dispose(): void; }

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left); const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
function readBody(req: IncomingMessage, limit: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []; let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('body_too_large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown); }
      catch { reject(new Error('invalid_json')); }
    });
    req.on('error', () => reject(new Error('request_failed')));
  });
}
function sse(res: ServerResponse, type: string, data: unknown): void {
  res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Local Responses API gateway for Codex. Codex receives only a short-lived gateway token;
 * provider API credentials remain inside the provider implementation.
 */
export class CodexResponsesGateway {
  private readonly server: Server;
  private readonly registrations = new Map<string, GatewayRegistration>();
  private started?: Promise<string>;
  private closed = false;
  private readonly host: string;
  private readonly port: number;
  private readonly maxBodyBytes: number;

  constructor(private readonly options: CodexResponsesGatewayOptions) {
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? 0;
    this.maxBodyBytes = options.maxBodyBytes ?? 8 * 1024 * 1024;
    this.server = createServer((req, res) => { void this.handle(req, res); });
  }

  start(): Promise<string> {
    if (this.closed) return Promise.reject(new Error('gateway_closed'));
    if (this.started) return this.started;
    this.started = new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, () => {
        this.server.off('error', reject);
        const address = this.server.address();
        if (!address || typeof address === 'string') { reject(new Error('gateway_address_unavailable')); return; }
        resolve(`http://${this.host}:${address.port}/v1`);
      });
    });
    return this.started;
  }

  async register(providerId: string, modelId: string): Promise<CodexGatewayLease> {
    const baseUrl = await this.start();
    if (!this.options.providers.isAvailable(providerId)) throw new Error('provider_unavailable');
    const token = randomBytes(32).toString('base64url');
    this.registrations.set(token, { token, providerId, modelId });
    let active = true;
    return {
      baseUrl, token, model: modelId,
      dispose: () => { if (!active) return; active = false; this.registrations.delete(token); },
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'POST') {
      sendJson(res, 405, { error: { message: 'Method not allowed', type: 'invalid_request_error' } });
      return;
    }
    if ((req.method === 'GET' && req.url !== '/v1/models') ||
        (req.method === 'POST' && req.url !== '/v1/responses')) {
      sendJson(res, 404, { error: { message: 'Not found', type: 'invalid_request_error' } });
      return;
    }
    const authorization = req.headers.authorization ?? '';
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    const registration = [...this.registrations.values()].find((entry) => safeEqual(entry.token, token));
    if (!registration) { sendJson(res, 401, { error: { message: 'Authentication failed', type: 'authentication_error' } }); return; }
    if (req.method === 'GET') {
      sendJson(res, 200, { object: 'list', data: [{ id: registration.modelId, object: 'model', created: 0, owned_by: registration.providerId }] });
      return;
    }

    try {
      const request = await readBody(req, this.maxBodyBytes);
      const input = request && typeof request === 'object' ? request as Record<string, unknown> : {};
      if (input.model !== registration.modelId) {
        sendJson(res, 400, { error: { message: 'Requested model does not match this Codex session.', type: 'invalid_request_error' } });
        return;
      }
      const provider = this.options.providers.get(registration.providerId) as (IProvider & {
        codexResponses?: (request: unknown, signal?: AbortSignal) => Promise<Record<string, unknown>>;
      }) | undefined;
      if (!provider?.codexResponses) {
        sendJson(res, 503, { error: { message: 'Provider does not implement the Codex Responses adapter.', type: 'server_error' } });
        return;
      }
      const controller = new AbortController();
      req.on('close', () => { if (!req.complete) controller.abort(); });
      const response = await provider.codexResponses(input, controller.signal);
      if (input.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' });
        const responseId = response.id;
        sse(res, 'response.created', { type: 'response.created', response: { id: responseId, object: 'response', status: 'in_progress', output: [] } });
        sse(res, 'response.in_progress', { type: 'response.in_progress', response: { ...response, status: 'in_progress', output: [] } });
        const output = Array.isArray(response.output) ? response.output : [];
        for (let index = 0; index < output.length; index++) {
          const item = output[index];
          if (!item || typeof item !== 'object') continue;
          const finalItem = item as Record<string, unknown>;
          const itemType = finalItem.type;
          const inProgressItem: Record<string, unknown> = {
            ...finalItem,
            status: 'in_progress',
            ...(itemType === 'message' ? { content: [] } : {}),
            ...(itemType === 'function_call' ? { arguments: '' } : {}),
          };
          sse(res, 'response.output_item.added', {
            type: 'response.output_item.added',
            output_index: index,
            item: inProgressItem,
          });
          if (itemType === 'message') {
            const parts = Array.isArray(finalItem.content) ? finalItem.content : [];
            for (let contentIndex = 0; contentIndex < parts.length; contentIndex++) {
              const part = parts[contentIndex] as Record<string, unknown>;
              if (part.type !== 'output_text' || typeof part.text !== 'string') continue;
              const emptyPart = { type: 'output_text', text: '', annotations: [] };
              sse(res, 'response.content_part.added', {
                type: 'response.content_part.added',
                item_id: finalItem.id,
                output_index: index,
                content_index: contentIndex,
                part: emptyPart,
              });
              sse(res, 'response.output_text.delta', {
                type: 'response.output_text.delta',
                item_id: finalItem.id,
                output_index: index,
                content_index: contentIndex,
                delta: part.text,
              });
              sse(res, 'response.output_text.done', {
                type: 'response.output_text.done',
                item_id: finalItem.id,
                output_index: index,
                content_index: contentIndex,
                text: part.text,
              });
              sse(res, 'response.content_part.done', {
                type: 'response.content_part.done',
                item_id: finalItem.id,
                output_index: index,
                content_index: contentIndex,
                part,
              });
            }
          } else if (itemType === 'function_call' && typeof finalItem.arguments === 'string') {
            sse(res, 'response.function_call_arguments.delta', {
              type: 'response.function_call_arguments.delta',
              item_id: finalItem.id,
              output_index: index,
              delta: finalItem.arguments,
            });
            sse(res, 'response.function_call_arguments.done', {
              type: 'response.function_call_arguments.done',
              item_id: finalItem.id,
              output_index: index,
              arguments: finalItem.arguments,
            });
          }
          sse(res, 'response.output_item.done', {
            type: 'response.output_item.done',
            output_index: index,
            item: finalItem,
          });
        }
        sse(res, 'response.completed', { type: 'response.completed', response });
        res.end();
      } else sendJson(res, 200, response);
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      const message = error instanceof Error && error.message === 'body_too_large' ? 'Request body too large.' : 'NVIDIA NIM request failed.';
      sendJson(res, error instanceof Error && error.message === 'body_too_large' ? 413 : 502, { error: { message, type: 'server_error' } });
    }
  }

  async stop(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.registrations.clear();
    if (!this.started) return;
    await this.started;
    await new Promise<void>((resolve, reject) => this.server.close((error) => error ? reject(error) : resolve()));
  }
}

/** The only credential passed to Codex is this short-lived local-gateway token. */
export function codexResponsesGatewayEnvironment(lease: CodexGatewayLease): NodeJS.ProcessEnv {
  return { CLUE_CODEX_GATEWAY_AUTH: lease.token };
}

/** Codex config overrides for the local gateway. The NIM credential is never passed to Codex. */
export function codexResponsesGatewayArgs(lease: CodexGatewayLease): string[] {
  return [
    '-c', 'model_provider="clue-nvidia"',
    '-c', `model="${lease.model.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`,
    '-c', `model_providers.clue-nvidia.base_url="${lease.baseUrl}"`,
    '-c', 'model_providers.clue-nvidia.wire_api="responses"',
    '-c', 'model_providers.clue-nvidia.name="CLUE NVIDIA NIM"',
    '-c', 'model_providers.clue-nvidia.requires_openai_auth=false',
    '-c', 'model_providers.clue-nvidia.env_http_headers={ "Authorization" = "CLUE_CODEX_GATEWAY_AUTH" }',
  ];
}


export interface StartNvidiaCodexAppServerOptions {
  readonly gateway: CodexResponsesGateway;
  readonly modelId: string;
  readonly cwd: string;
  readonly codexHome: string;
  readonly executable?: string;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Start a real Codex app-server session against NVIDIA NIM through CLUE's local
 * Responses gateway. The child receives only the ephemeral gateway token.
 */
export async function startNvidiaCodexAppServer(options: StartNvidiaCodexAppServerOptions): Promise<{
  readonly client: CodexAppServerClient;
  readonly lease: CodexGatewayLease;
  stop(): Promise<void>;
}> {
  const lease = await options.gateway.register('nvidia', options.modelId);
  const environment = {
    ...process.env,
    ...(options.env ?? {}),
    ...codexResponsesGatewayEnvironment(lease),
  };
  const client = new CodexAppServerClient({
    cwd: options.cwd,
    codexHome: options.codexHome,
    ...(options.executable ? { executable: options.executable } : {}),
    args: [...codexResponsesGatewayArgs(lease), 'app-server', '--listen', 'stdio://'],
    env: environment,
  });
  try {
    await client.start();
  } catch (error) {
    lease.dispose();
    throw error;
  }
  let stopped = false;
  return {
    client,
    lease,
    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      try { await client.stop(); }
      finally { lease.dispose(); }
    },
  };
}
