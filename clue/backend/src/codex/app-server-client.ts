import { EventEmitter } from 'node:events';
import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptions } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import { isAbsolute } from 'node:path';
import {
  CLUE_CODEX_HANDSHAKE_CAPABILITIES,
  codexInitializeParamsSchema,
  codexInitializeResultMetaSchema,
  codexJsonRpcEnvelopeSchema,
  type JsonRpcCorrelationId,
} from '../api/codex-protocol.contracts.js';

export type CodexTransportFailureKind =
  | 'invalid_configuration'
  | 'not_started'
  | 'closed'
  | 'process'
  | 'protocol'
  | 'timeout'
  | 'shutdown_timeout'
  | 'write';

export class CodexAppServerTransportError extends Error {
  readonly name = 'CodexAppServerTransportError';

  constructor(
    readonly kind: CodexTransportFailureKind,
    message: string
  ) {
    super(message);
  }
}

export class CodexAppServerRpcError extends Error {
  readonly name = 'CodexAppServerRpcError';

  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown
  ) {
    super(message);
  }
}

export interface CodexAppServerReady {
  readonly userAgent: string;
  readonly platformFamily: string;
  readonly platformOs: string;
}

export interface CodexNotification {
  readonly method: string;
  readonly params?: unknown;
}

export interface CodexServerRequest {
  readonly id: JsonRpcCorrelationId;
  readonly method: string;
  readonly params?: unknown;
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

export type CodexSpawnFactory = (
  command: string,
  args: string[],
  options: SpawnOptions
) => ChildProcessWithoutNullStreams;

export interface CodexAppServerClientOptions {
  /** Absolute workspace directory supplied by the authenticated backend boundary. */
  readonly cwd: string;
  /** Dedicated Codex home for this execution principal; never share between users. */
  readonly codexHome: string;
  readonly executable?: string;
  readonly args?: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
  readonly requestTimeoutMs?: number;
  readonly maxFrameBytes?: number;
  readonly spawnProcess?: CodexSpawnFactory;
}

const CODEX_ENV_ALLOWLIST = [
  'PATH',
  'Path',
  'PATHEXT',
  'HOME',
  'USER',
  'LOGNAME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'SystemRoot',
  'WINDIR',
  'COMSPEC',
  'APPDATA',
  'LOCALAPPDATA',
  'TMP',
  'TEMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  // Ephemeral local-gateway bearer token only; never a provider credential.
  'CLUE_CODEX_GATEWAY_AUTH',
] as const;

/**
 * Builds a deliberately narrow environment for the Codex child process.
 * Provider credentials such as NVIDIA_NIM_API_KEY are never inherited.
 */
export function buildCodexProcessEnvironment(
  source: NodeJS.ProcessEnv,
  codexHome: string
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const key of CODEX_ENV_ALLOWLIST) {
    const value = source[key];
    if (value !== undefined) environment[key] = value;
  }
  environment.CODEX_HOME = codexHome;
  return environment;
}

/**
 * Owns one Codex app-server process and its newline-delimited JSON-RPC connection.
 *
 * One client belongs to one execution principal and one CODEX_HOME. It deliberately
 * does not implement agent orchestration, persistence, HTTP, or a second model loop.
 */
export class CodexAppServerClient {
  private readonly events = new EventEmitter();
  private readonly pending = new Map<JsonRpcCorrelationId, PendingRequest>();
  private readonly respondedServerRequests = new Set<JsonRpcCorrelationId>();
  private serverRequestHandler: ((request: CodexServerRequest) => void | Promise<void>) | undefined;
  private readonly executable: string;
  private readonly args: string[];
  private readonly environment: NodeJS.ProcessEnv;
  private readonly spawnProcess: CodexSpawnFactory;
  private readonly requestTimeoutMs: number;
  private readonly maxFrameBytes: number;
  private child: ChildProcessWithoutNullStreams | undefined;
  private lines: Interface | undefined;
  private nextRequestId = 1;
  private initialized = false;
  private processClosed = false;
  private failed = false;
  private startPromise: Promise<CodexAppServerReady> | undefined;
  private stopPromise: Promise<void> | undefined;

  constructor(private readonly options: CodexAppServerClientOptions) {
    if (!isAbsolute(options.cwd) || !isAbsolute(options.codexHome)) {
      throw new CodexAppServerTransportError(
        'invalid_configuration',
        'Codex workspace and CODEX_HOME must be absolute paths.'
      );
    }

    this.executable = options.executable ?? 'codex';
    this.args = [...(options.args ?? ['app-server', '--listen', 'stdio://'])];
    this.environment = buildCodexProcessEnvironment(options.env ?? process.env, options.codexHome);
    this.spawnProcess = options.spawnProcess ?? (spawn as unknown as CodexSpawnFactory);
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.maxFrameBytes = options.maxFrameBytes ?? 8 * 1024 * 1024;

    if (!Number.isSafeInteger(this.requestTimeoutMs) || this.requestTimeoutMs < 1) {
      throw new CodexAppServerTransportError('invalid_configuration', 'Invalid Codex request timeout.');
    }
    if (!Number.isSafeInteger(this.maxFrameBytes) || this.maxFrameBytes < 1024) {
      throw new CodexAppServerTransportError('invalid_configuration', 'Invalid Codex frame size limit.');
    }
  }

  start(): Promise<CodexAppServerReady> {
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.startProcess();
    return this.startPromise;
  }

  private async startProcess(): Promise<CodexAppServerReady> {
    if (this.processClosed || this.stopPromise) {
      throw new CodexAppServerTransportError('closed', 'Codex app-server client is closed.');
    }

    try {
      const child = this.spawnProcess(
        this.executable,
        this.args,
        {
          cwd: this.options.cwd,
          env: this.environment,
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
        }
      );
      this.child = child;
      // Drain stderr without forwarding provider or credential-bearing diagnostics to logs.
      child.stderr.resume();

      child.on('error', () => {
        this.fail(new CodexAppServerTransportError('process', 'Codex app-server process failed.'));
      });
      child.once('close', (code, signal) => this.handleProcessClose(code, signal));

      this.lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      this.lines.on('line', (line) => this.handleLine(line));

      const initializeParams = codexInitializeParamsSchema.parse({
        clientInfo: {
          name: 'clue',
          title: 'CLUE',
          version: '0.1.0',
        },
        capabilities: CLUE_CODEX_HANDSHAKE_CAPABILITIES,
      });

      const result = await this.request('initialize', initializeParams);
      const metadata = codexInitializeResultMetaSchema.parse(result);

      this.initialized = true;
      await this.notify('initialized');

      return {
        userAgent: metadata.userAgent,
        platformFamily: metadata.platformFamily,
        platformOs: metadata.platformOs,
      };
    } catch (error) {
      await this.stop();
      if (error instanceof Error) throw error;
      throw new CodexAppServerTransportError('process', 'Codex app-server failed to initialize.');
    }
  }

  onNotification(listener: (notification: CodexNotification) => void): () => void {
    this.events.on('notification', listener);
    return () => this.events.off('notification', listener);
  }

  onServerRequest(listener: (request: CodexServerRequest) => void | Promise<void>): () => void {
    if (this.serverRequestHandler) {
      throw new CodexAppServerTransportError('invalid_configuration', 'Only one Codex server-request handler may be registered.');
    }
    this.serverRequestHandler = listener;
    return () => {
      if (this.serverRequestHandler === listener) this.serverRequestHandler = undefined;
    };
  }

  onExit(listener: (exit: { readonly code: number | null; readonly signal: NodeJS.Signals | null }) => void): () => void {
    this.events.on('exit', listener);
    return () => this.events.off('exit', listener);
  }

  async request(
    method: string,
    params?: unknown,
    options: { readonly timeoutMs?: number } = {}
  ): Promise<unknown> {
    this.assertWritable();
    if (!this.initialized && method !== 'initialize') {
      throw new CodexAppServerTransportError('not_started', 'Codex handshake has not completed.');
    }
    if (!method.trim()) {
      throw new CodexAppServerTransportError('protocol', 'Codex RPC method must not be empty.');
    }

    const id = this.nextRequestId++;
    const message = params === undefined ? { id, method } : { id, method, params };
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
      throw new CodexAppServerTransportError('invalid_configuration', 'Invalid Codex request timeout.');
    }

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CodexAppServerTransportError('timeout', 'Codex app-server request timed out.'));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      void this.writeLine(message).catch(() => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        clearTimeout(pending.timer);
        pending.reject(new CodexAppServerTransportError('write', 'Could not write to Codex app-server.'));
      });
    });
  }

  async notify(method: string, params?: unknown): Promise<void> {
    this.assertWritable();
    if (!this.initialized) {
      throw new CodexAppServerTransportError('not_started', 'Codex handshake has not completed.');
    }
    if (!method.trim()) {
      throw new CodexAppServerTransportError('protocol', 'Codex notification method must not be empty.');
    }
    await this.writeLine(params === undefined ? { method } : { method, params });
  }

  async respond(id: JsonRpcCorrelationId, result: unknown): Promise<void> {
    this.assertWritable();
    await this.writeLine({ id, result });
    this.respondedServerRequests.add(id);
  }

  async respondError(id: JsonRpcCorrelationId, code: number, message: string, data?: unknown): Promise<void> {
    this.assertWritable();
    const error = data === undefined ? { code, message } : { code, message, data };
    await this.writeLine({ id, error });
    this.respondedServerRequests.add(id);
  }

  private assertWritable(): void {
    if (!this.child) {
      throw new CodexAppServerTransportError('not_started', 'Codex app-server process has not started.');
    }
    if (this.processClosed || this.failed || this.child.stdin.destroyed || this.child.stdin.writableEnded) {
      throw new CodexAppServerTransportError('closed', 'Codex app-server connection is not available.');
    }
  }

  private async writeLine(message: Record<string, unknown>): Promise<void> {
    const child = this.child;
    if (!child || this.processClosed || child.stdin.destroyed || child.stdin.writableEnded) {
      throw new CodexAppServerTransportError('closed', 'Codex app-server connection is not available.');
    }

    const line = JSON.stringify(message) + '\n';
    if (Buffer.byteLength(line, 'utf8') > this.maxFrameBytes) {
      throw new CodexAppServerTransportError('protocol', 'Codex JSON-RPC frame exceeds the configured limit.');
    }

    await new Promise<void>((resolve, reject) => {
      try {
        child.stdin.write(line, 'utf8', (error?: Error | null) => {
          if (error) reject(error);
          else resolve();
        });
      } catch {
        reject(new CodexAppServerTransportError('write', 'Could not write to Codex app-server.'));
      }
    });
  }

  private handleLine(line: string): void {
    if (Buffer.byteLength(line, 'utf8') > this.maxFrameBytes) {
      this.fail(new CodexAppServerTransportError('protocol', 'Codex JSON-RPC frame exceeds the configured limit.'));
      return;
    }
    if (!line.trim()) return;

    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch {
      this.fail(new CodexAppServerTransportError('protocol', 'Codex app-server emitted invalid JSON.'));
      return;
    }

    const parsed = codexJsonRpcEnvelopeSchema.safeParse(value);
    if (!parsed.success) {
      this.fail(new CodexAppServerTransportError('protocol', 'Codex app-server emitted an invalid JSON-RPC envelope.'));
      return;
    }

    const message = parsed.data as Record<string, unknown>;
    if (typeof message.method === 'string') {
      if (typeof message.id === 'string' || typeof message.id === 'number') {
        const request = {
          id: message.id as JsonRpcCorrelationId,
          method: message.method,
          ...(message.params !== undefined ? { params: message.params } : {}),
        };
        this.respondedServerRequests.delete(request.id);
        const handler = this.serverRequestHandler;
        if (!handler) {
          void this.respondError(request.id, -32601, 'No CLUE handler is registered for this Codex request.')
            .catch(() => this.fail(new CodexAppServerTransportError('write', 'Could not reject an unhandled Codex request.')))
            .finally(() => this.respondedServerRequests.delete(request.id));
        } else {
          // EventEmitter does not observe promises returned by async listeners. Dispatch
          // the single protocol handler explicitly so rejected approvals cannot become
          // unhandled promise rejections or terminate the backend process.
          void Promise.resolve()
            .then(() => handler(request))
            .catch(async () => {
              if (this.respondedServerRequests.has(request.id)) return;
              try {
                await this.respondError(request.id, -32603, 'CLUE failed to handle the Codex server request.');
              } catch {
                this.fail(new CodexAppServerTransportError('write', 'Could not reject a failed Codex server request.'));
              }
            })
            .finally(() => this.respondedServerRequests.delete(request.id));
        }
      } else {
        this.events.emit('notification', {
          method: message.method,
          ...(message.params !== undefined ? { params: message.params } : {}),
        } satisfies CodexNotification);
      }
      return;
    }

    if (typeof message.id === 'string' || typeof message.id === 'number') {
      const pending = this.pending.get(message.id as JsonRpcCorrelationId);
      if (!pending) return;
      this.pending.delete(message.id as JsonRpcCorrelationId);
      clearTimeout(pending.timer);

      if (message.error && typeof message.error === 'object') {
        const rpcError = message.error as { code: number; message: string; data?: unknown };
        pending.reject(new CodexAppServerRpcError(rpcError.code, rpcError.message, rpcError.data));
      } else if ('result' in message) {
        pending.resolve(message.result);
      } else {
        pending.reject(new CodexAppServerTransportError('protocol', 'Codex response has neither result nor error.'));
      }
    }
  }

  private fail(error: Error): void {
    if (this.failed || this.processClosed) return;
    this.failed = true;
    this.rejectPending(error);
    try {
      this.child?.kill('SIGTERM');
    } catch {
      // Process cleanup is best-effort; pending requests have already been rejected.
    }
  }

  private handleProcessClose(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.processClosed) return;
    this.processClosed = true;
    this.lines?.close();
    this.rejectPending(new CodexAppServerTransportError('closed', 'Codex app-server process exited.'));
    this.events.emit('exit', { code, signal });
    this.events.emit('closed');
  }

  private rejectPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  stop(gracefulShutdownMs = 1_500): Promise<void> {
    if (!Number.isSafeInteger(gracefulShutdownMs) || gracefulShutdownMs < 0) {
      return Promise.reject(new CodexAppServerTransportError('invalid_configuration', 'Invalid Codex shutdown timeout.'));
    }
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = this.stopProcess(gracefulShutdownMs);
    return this.stopPromise;
  }

  private async stopProcess(gracefulShutdownMs: number): Promise<void> {
    const child = this.child;
    if (!child || this.processClosed) return;

    let terminateTimer: NodeJS.Timeout | undefined;
    let forceTimer: NodeJS.Timeout | undefined;
    let confirmationTimer: NodeJS.Timeout | undefined;
    let onClosed: (() => void) | undefined;

    const closed = new Promise<void>((resolve, reject) => {
      onClosed = resolve;
      if (this.processClosed) {
        resolve();
        return;
      }

      this.events.once('closed', onClosed);
      terminateTimer = setTimeout(() => {
        if (!this.processClosed) {
          try { child.kill('SIGTERM'); } catch { /* Confirmation timeout remains authoritative. */ }
        }
      }, gracefulShutdownMs);

      forceTimer = setTimeout(() => {
        if (!this.processClosed) {
          try { child.kill('SIGKILL'); } catch { /* Confirmation timeout remains authoritative. */ }
          // A successful kill signal is not proof of process exit. Require the
          // child's close event and fail explicitly if the OS never confirms it.
          confirmationTimer = setTimeout(() => {
            if (!this.processClosed) {
              reject(new CodexAppServerTransportError(
                'shutdown_timeout',
                'Codex app-server did not confirm process exit after SIGKILL.'
              ));
            }
          }, 2_000);
        }
      }, gracefulShutdownMs + 1_000);
    });

    try {
      try {
        child.stdin.end();
      } catch {
        // The process may already be shutting down.
      }

      await closed;
      this.rejectPending(new CodexAppServerTransportError('closed', 'Codex app-server client stopped.'));
    } catch (error) {
      this.rejectPending(error instanceof Error
        ? error
        : new CodexAppServerTransportError('shutdown_timeout', 'Codex app-server shutdown was not confirmed.'));
      throw error;
    } finally {
      if (onClosed) this.events.off('closed', onClosed);
      if (terminateTimer) clearTimeout(terminateTimer);
      if (forceTimer) clearTimeout(forceTimer);
      if (confirmationTimer) clearTimeout(confirmationTimer);
    }
  }
}
