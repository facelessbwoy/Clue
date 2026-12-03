import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams, SpawnOptions } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CodexAppServerClient,
  CodexAppServerTransportError,
  type CodexSpawnFactory,
} from '../codex/app-server-client.js';

class FakeCodexProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  private input = '';
  private closed = false;
  readonly received: Record<string, unknown>[] = [];

  constructor(private readonly ignoreShutdown = false) {
    super();
    this.stdin.on('data', (chunk: Buffer) => {
      this.input += chunk.toString('utf8');
      while (this.input.includes('\n')) {
        const index = this.input.indexOf('\n');
        const line = this.input.slice(0, index);
        this.input = this.input.slice(index + 1);
        if (line) this.handle(JSON.parse(line) as Record<string, unknown>);
      }
    });
    this.stdin.on('finish', () => { if (!this.ignoreShutdown) this.close(0, null); });
  }

  private handle(message: Record<string, unknown>): void {
    this.received.push(message);
    const method = message.method;
    const id = message.id;

    if (method === 'initialize') {
      this.send({
        id,
        result: {
          userAgent: 'codex-test',
          codexHome: '/tmp/codex-test',
          platformFamily: 'unix',
          platformOs: 'linux',
        },
      });
      return;
    }

    if (method === 'simulate/no-response') return;

    if (method === 'simulate/notification') {
      this.send({ method: 'item/agentMessage/delta', params: { delta: 'hello' } });
    }

    if (method === 'simulate/server-request') {
      this.send({
        id: 'server-request-1',
        method: 'item/commandExecution/requestApproval',
        params: { command: 'test-command' },
      });
    }

    if (typeof id === 'string' || typeof id === 'number') {
      this.send({ id, result: { accepted: true } });
    }
  }

  private send(message: Record<string, unknown>): void {
    this.stdout.write(JSON.stringify(message) + '\n');
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    if (!this.ignoreShutdown) this.close(null, signal);
    return true;
  }

  private close(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.closed) return;
    this.closed = true;
    this.emit('close', code, signal);
  }
}

function createClient(
  child: FakeCodexProcess,
  options: { readonly env?: NodeJS.ProcessEnv; readonly onSpawn?: (options: SpawnOptions) => void } = {}
): CodexAppServerClient {
  const spawnProcess: CodexSpawnFactory = (_command, _args, spawnOptions) => {
    options.onSpawn?.(spawnOptions);
    return child as unknown as ChildProcessWithoutNullStreams;
  };

  return new CodexAppServerClient({
    cwd: '/workspace',
    codexHome: '/tmp/clue-codex-user-1',
    env: options.env ?? {},
    spawnProcess,
    requestTimeoutMs: 100,
  });
}

describe('Codex app-server JSONL client', () => {
  it('starts the pinned app-server, completes initialize, and correlates RPC responses', async () => {
    const child = new FakeCodexProcess();
    const client = createClient(child);

    const ready = await client.start();
    assert.equal(ready.userAgent, 'codex-test');
    assert.equal(ready.platformOs, 'linux');

    const response = await client.request('thread/start', { cwd: '/workspace' });
    assert.deepEqual(response, { accepted: true });

    const initialize = child.received[0]!;
    assert.equal(initialize.method, 'initialize');
    assert.equal('jsonrpc' in initialize, false);
    assert.deepEqual(child.received[1], { method: 'initialized' });

    await client.stop();
  });

  it('forwards notifications and answers server-originated requests', async () => {
    const child = new FakeCodexProcess();
    const client = createClient(child);
    await client.start();

    const notification = new Promise<string>((resolve) => {
      client.onNotification((event) => resolve(event.method));
    });
    const serverRequest = new Promise<string>((resolve) => {
      client.onServerRequest(async (request) => {
        await client.respond(request.id, { decision: 'accept' });
        resolve(request.method);
      });
    });

    await client.request('simulate/notification', {});
    await client.request('simulate/server-request', {});

    assert.equal(await notification, 'item/agentMessage/delta');
    assert.equal(await serverRequest, 'item/commandExecution/requestApproval');
    assert.ok(child.received.some((message) =>
      message.id === 'server-request-1' && 'result' in message
    ));

    await client.stop();
  });

  it('does not inherit provider or ambient API credentials into the Codex process', async () => {
    const child = new FakeCodexProcess();
    let spawnedOptions: SpawnOptions | undefined;
    const client = createClient(child, {
      env: {
        PATH: '/usr/bin',
        HOME: '/home/clue',
        OPENAI_API_KEY: 'ambient-key',
        NVIDIA_NIM_API_KEY: 'must-not-cross-process-boundary',
      },
      onSpawn: (options) => { spawnedOptions = options; },
    });

    await client.start();
    const env = spawnedOptions?.env as NodeJS.ProcessEnv;
    assert.equal(env.CODEX_HOME, '/tmp/clue-codex-user-1');
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.NVIDIA_NIM_API_KEY, undefined);
    assert.equal(spawnedOptions?.shell, false);

    await client.stop();
  });

  it('converts rejected async server-request handlers into a protocol error', async () => {
    const child = new FakeCodexProcess();
    const client = createClient(child);
    await client.start();

    client.onServerRequest(async () => {
      await Promise.resolve();
      throw new Error('private handler detail');
    });

    await client.request('simulate/server-request', {});
    await new Promise((resolve) => setImmediate(resolve));
    const response = child.received.find((message) => message.id === 'server-request-1' && 'error' in message);
    assert.ok(response);
    assert.deepEqual(response.error, {
      code: -32603,
      message: 'CLUE failed to handle the Codex server request.',
    });
    assert.equal(JSON.stringify(response).includes('private handler detail'), false);

    await client.stop();
  });

  it('rejects shutdown when the child never confirms process exit', async () => {
    const child = new FakeCodexProcess(true);
    const client = createClient(child);
    await client.start();

    await assert.rejects(client.stop(0), (error: unknown) =>
      error instanceof CodexAppServerTransportError && error.kind === 'shutdown_timeout'
    );
  });

  it('rejects invalid shutdown timeout values', async () => {
    const child = new FakeCodexProcess();
    const client = createClient(child);
    await client.start();
    await assert.rejects(client.stop(-1), (error: unknown) =>
      error instanceof CodexAppServerTransportError && error.kind === 'invalid_configuration'
    );
    await client.stop();
  });

  it('rejects non-initialization requests before the handshake', async () => {
    const child = new FakeCodexProcess();
    const client = createClient(child);

    await assert.rejects(
      client.request('thread/start', {}),
      (error: unknown) => error instanceof CodexAppServerTransportError && error.kind === 'not_started'
    );
  });

  it('rejects pending requests when the app-server process exits', async () => {
    const child = new FakeCodexProcess();
    const client = createClient(child);
    await client.start();

    const pending = client.request('simulate/no-response', {}, { timeoutMs: 500 });
    child.kill('SIGTERM');
    await assert.rejects(
      pending,
      (error: unknown) => error instanceof CodexAppServerTransportError && error.kind === 'closed'
    );
    await client.stop();
  });

  it('times out an unanswered request without leaving it pending', async () => {
    const child = new FakeCodexProcess();
    const client = createClient(child);
    await client.start();

    await assert.rejects(
      client.request('simulate/no-response', {}, { timeoutMs: 10 }),
      (error: unknown) => error instanceof CodexAppServerTransportError && error.kind === 'timeout'
    );

    await client.stop();
  });
});
