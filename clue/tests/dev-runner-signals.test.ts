/**
 * Regression tests for startup/shutdown coordination in the managed development
 * runner (`runManagedPlatform`).
 *
 * A SIGINT/SIGTERM that arrives while `init()` or `start()` is still running
 * must not call `stop()` concurrently with startup: that races the startup
 * operation and is an invalid lifecycle transition (`initializing -> stopping`,
 * `starting -> stopping`). The runner records such a request, lets startup
 * settle, and then shuts down exactly once.
 *
 * Every test drives a child process through `tests/support/dev-runner-harness.ts`
 * with real OS signals and synchronization barriers, so no assertion depends on
 * how long an operation takes.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ErrorCode } from '../shared/dist/index.js';
import type { ManagedPlatformPhase } from '../dist/index.js';
import type {
  GateName,
  HarnessConfig,
  HarnessEvent,
  PlatformEvent,
} from './support/dev-runner-harness.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const clueRoot = resolve(__dirname, '..');
const harnessPath = resolve(__dirname, 'support', 'dev-runner-harness.ts');

const WAIT_TIMEOUT_MS = 30_000;

type EventOf<T extends HarnessEvent['type']> = Extract<HarnessEvent, { type: T }>;

interface ExitResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

interface Waiter {
  readonly predicate: (event: HarnessEvent, events: ReadonlyArray<HarnessEvent>) => boolean;
  readonly resolve: (event: HarnessEvent) => void;
  readonly timer: NodeJS.Timeout;
}

/** Parent-side driver for one harness child process. */
class DevRunnerHarness {
  private readonly child: ChildProcess;
  private readonly events: HarnessEvent[] = [];
  private readonly waiters = new Set<Waiter>();
  private readonly outputChunks: string[] = [];
  private readonly exit: Promise<ExitResult>;

  constructor(config: HarnessConfig) {
    this.child = spawn(process.execPath, [harnessPath], {
      cwd: clueRoot,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        ...process.env,
        LOG_LEVEL: 'error',
        CLUE_DEV_RUNNER_HARNESS: JSON.stringify(config),
      },
    });

    this.child.stdout?.setEncoding('utf8');
    this.child.stdout?.on('data', (chunk: string) => {
      this.outputChunks.push(chunk);
    });
    this.child.stderr?.setEncoding('utf8');
    this.child.stderr?.on('data', (chunk: string) => {
      this.outputChunks.push(chunk);
    });

    this.child.on('message', (message: unknown) => {
      this.receive(message as HarnessEvent);
    });

    this.exit = new Promise<ExitResult>((resolveExit) => {
      this.child.once('exit', (code, signal) => {
        resolveExit({ code, signal });
      });
    });
  }

  get received(): ReadonlyArray<HarnessEvent> {
    return this.events;
  }

  output(): string {
    return this.outputChunks.join('');
  }

  /** Resolves with the first matching event, whether it already arrived or not. */
  waitFor<T extends HarnessEvent>(
    description: string,
    predicate: (event: HarnessEvent) => event is T
  ): Promise<T> {
    const existing = this.events.find(predicate);
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }

    return new Promise<T>((resolveEvent, rejectEvent) => {
      const timer = setTimeout(() => {
        this.waiters.delete(waiter);
        rejectEvent(new Error(`Timed out waiting for ${description}.\n${this.diagnostics()}`));
      }, WAIT_TIMEOUT_MS);

      const waiter: Waiter = {
        predicate: (event) => predicate(event),
        resolve: (event) => {
          resolveEvent(event as T);
        },
        timer,
      };
      this.waiters.add(waiter);
    });
  }

  /**
   * Resolves once at least `expected` matching events have been received.
   *
   * `waitFor` resolves on the first match, including one that arrived earlier, so it
   * cannot synchronize on repeated signals that produce identical output. This variant
   * counts matches, so the second and third deferred notices are awaited as new events.
   */
  waitForCount(
    description: string,
    predicate: (event: HarnessEvent) => boolean,
    expected: number
  ): Promise<void> {
    if (count(this.events, predicate) >= expected) {
      return Promise.resolve();
    }

    return new Promise<void>((resolveCount, rejectCount) => {
      const timer = setTimeout(() => {
        this.waiters.delete(waiter);
        rejectCount(
          new Error(`Timed out waiting for ${expected} × ${description}.\n${this.diagnostics()}`)
        );
      }, WAIT_TIMEOUT_MS);

      const waiter: Waiter = {
        predicate: (_event, events) => count(events, predicate) >= expected,
        resolve: () => {
          clearTimeout(timer);
          resolveCount();
        },
        timer,
      };
      this.waiters.add(waiter);
    });
  }

  signal(signal: NodeJS.Signals): void {
    assert.equal(this.child.kill(signal), true, `failed to deliver ${signal}`);
  }

  release(gate: GateName): void {
    this.child.send?.({ type: 'release', gate });
  }

  /** Waits for the runner to finish and for the process to exit. */
  async waitForExit(): Promise<ExitResult> {
    await this.waitFor('the runner to finish', isRunnerFinished);

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolveTimeout) => {
      timer = setTimeout(() => {
        resolveTimeout('timeout');
      }, WAIT_TIMEOUT_MS);
    });

    try {
      const result = await Promise.race([this.exit, timeout]);
      if (result === 'timeout') {
        assert.fail(`The runner finished but the process did not exit.\n${this.diagnostics()}`);
      }
      return result;
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  dispose(): void {
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill('SIGKILL');
    }
  }

  private receive(event: HarnessEvent): void {
    this.events.push(event);
    for (const waiter of [...this.waiters]) {
      if (waiter.predicate(event, this.events)) {
        clearTimeout(waiter.timer);
        this.waiters.delete(waiter);
        waiter.resolve(event);
      }
    }
  }

  private diagnostics(): string {
    const events = this.events.map((event) => `  ${JSON.stringify(event)}`).join('\n');
    return `Events:\n${events}\nProcess output:\n${this.output()}`;
  }
}

function isGate(gate: GateName): (event: HarnessEvent) => event is EventOf<'gate-entered'> {
  return (event): event is EventOf<'gate-entered'> =>
    event.type === 'gate-entered' && event.gate === gate;
}

function isPlatformEvent(
  name: PlatformEvent
): (event: HarnessEvent) => event is EventOf<'platform'> {
  return (event): event is EventOf<'platform'> =>
    event.type === 'platform' && event.event === name;
}

function isPhase(
  phase: ManagedPlatformPhase
): (event: HarnessEvent) => event is EventOf<'phase'> {
  return (event): event is EventOf<'phase'> => event.type === 'phase' && event.phase === phase;
}

function isLog(pattern: RegExp): (event: HarnessEvent) => event is EventOf<'log'> {
  return (event): event is EventOf<'log'> => event.type === 'log' && pattern.test(event.message);
}

function isSnapshot(event: HarnessEvent): event is EventOf<'snapshot'> {
  return event.type === 'snapshot';
}

function isRunnerFinished(event: HarnessEvent): event is EventOf<'runner-finished'> {
  return event.type === 'runner-finished';
}

function count(
  events: ReadonlyArray<HarnessEvent>,
  predicate: (event: HarnessEvent) => boolean
): number {
  return events.filter(predicate).length;
}

function indexOfEvent(
  events: ReadonlyArray<HarnessEvent>,
  predicate: (event: HarnessEvent) => boolean
): number {
  const index = events.findIndex(predicate);
  assert.notEqual(index, -1, 'the expected event must be present');
  return index;
}

function single<T extends HarnessEvent>(
  events: ReadonlyArray<HarnessEvent>,
  predicate: (event: HarnessEvent) => event is T
): T {
  const matches = events.filter(predicate);
  assert.equal(matches.length, 1, `expected exactly one matching event, received ${matches.length}`);
  const [match] = matches;
  assert.ok(match);
  return match;
}

function logMessages(events: ReadonlyArray<HarnessEvent>, pattern: RegExp): string[] {
  return events
    .filter((event): event is EventOf<'log'> => event.type === 'log')
    .map((event) => event.message)
    .filter((message) => pattern.test(message));
}

function phases(events: ReadonlyArray<HarnessEvent>): ManagedPlatformPhase[] {
  return events
    .filter((event): event is EventOf<'phase'> => event.type === 'phase')
    .map((event) => event.phase);
}

function assertNoLifecycleViolations(harness: DevRunnerHarness): void {
  const events = harness.received;

  assert.deepEqual(
    events.filter(
      (event) => event.type === 'unhandled-rejection' || event.type === 'uncaught-exception'
    ),
    [],
    'no unhandled promise rejections or uncaught exceptions'
  );

  assert.deepEqual(
    events.filter(
      (event) => event.type === 'platform' && event.code === ErrorCode.LIFECYCLE_TRANSITION_INVALID
    ),
    [],
    'no platform operation may fail with an invalid lifecycle transition'
  );

  assert.deepEqual(
    logMessages(events, /Invalid .*lifecycle transition/),
    [],
    'no invalid lifecycle transition may be attempted'
  );

  assert.deepEqual(
    logMessages(events, /^\[CLUE\] Platform shutdown failed/),
    [],
    'the shutdown must not fail'
  );
}

function assertNoErrorOutput(harness: DevRunnerHarness): void {
  const problems = harness.received.filter(
    (event) => event.type === 'log' && (event.level === 'error' || event.level === 'warn')
  );
  assert.deepEqual(
    problems.map((event) => JSON.stringify(event)),
    [],
    'no error or warning output'
  );
}

function assertSingleCleanShutdown(harness: DevRunnerHarness, reason: string): void {
  const events = harness.received;

  assert.deepEqual(logMessages(events, /^\[CLUE\] Shutting down/), [
    `[CLUE] Shutting down (${reason})`,
  ]);
  assert.equal(count(events, isPlatformEvent('stop-entered')), 1, 'stop() must be entered once');
  assert.equal(count(events, isPlatformEvent('stop-settled')), 1, 'stop() must settle once');
  assert.deepEqual(logMessages(events, /^\[CLUE\] Platform stopped/), [
    '[CLUE] Platform stopped (stopped)',
  ]);

  const snapshot = single(events, isSnapshot);
  assert.equal(snapshot.platform, 'stopped');
  assert.equal(snapshot.host, 'stopped');
  assert.equal(snapshot.manager, 'stopped');
  assert.equal(snapshot.containerDisposed, true, 'the DI container must be disposed');
  assert.equal(
    Object.values(snapshot.modules).includes('active'),
    false,
    'no module may stay active'
  );
}

describe('Development runner signal coordination', () => {
  it('defers a SIGTERM received during platform.init() until startup settles', async () => {
    const harness = new DevRunnerHarness({ holdInit: true });
    try {
      const gate = await harness.waitFor('the init barrier', isGate('init'));
      assert.equal(gate.state, 'initializing');

      harness.signal('SIGTERM');
      await harness.waitFor('the deferred shutdown notice', isLog(/Received SIGTERM during startup/));

      // The shutdown must not start while init() is still in flight.
      assert.equal(count(harness.received, isPlatformEvent('stop-entered')), 0);
      assert.equal(count(harness.received, isPlatformEvent('init-settled')), 0);

      harness.release('init');
      const exit = await harness.waitForExit();

      assert.equal(exit.code, 0);
      assert.equal(exit.signal, null);

      const events = harness.received;
      assert.deepEqual(phases(events), ['starting', 'running', 'stopping', 'stopped']);
      assert.ok(
        indexOfEvent(events, isLog(/Received SIGTERM during startup/)) <
          indexOfEvent(events, isPlatformEvent('init-settled')),
        'the signal must be recorded before init() settles'
      );
      assert.ok(
        indexOfEvent(events, isPlatformEvent('init-settled')) <
          indexOfEvent(events, isPlatformEvent('start-settled'))
      );
      assert.ok(
        indexOfEvent(events, isPlatformEvent('start-settled')) <
          indexOfEvent(events, isPlatformEvent('stop-entered')),
        'stop() must not run before startup has settled'
      );

      assertSingleCleanShutdown(harness, 'SIGTERM');
      assertNoLifecycleViolations(harness);
      assertNoErrorOutput(harness);
    } finally {
      harness.dispose();
    }
  });

  it('defers a SIGINT received during platform.start() until startup settles', async () => {
    const harness = new DevRunnerHarness({ holdStart: true });
    try {
      const gate = await harness.waitFor('the start barrier', isGate('start'));
      assert.equal(gate.state, 'starting');

      harness.signal('SIGINT');
      await harness.waitFor('the deferred shutdown notice', isLog(/Received SIGINT during startup/));

      // The shutdown must not start while start() is still in flight.
      assert.equal(count(harness.received, isPlatformEvent('stop-entered')), 0);
      assert.equal(count(harness.received, isPlatformEvent('start-settled')), 0);

      harness.release('start');
      const exit = await harness.waitForExit();

      assert.equal(exit.code, 0);
      assert.equal(exit.signal, null);

      const events = harness.received;
      assert.deepEqual(phases(events), ['starting', 'running', 'stopping', 'stopped']);
      assert.ok(
        indexOfEvent(events, isLog(/Received SIGINT during startup/)) <
          indexOfEvent(events, isPlatformEvent('start-settled')),
        'the signal must be recorded before start() settles'
      );
      assert.ok(
        indexOfEvent(events, isPlatformEvent('start-settled')) <
          indexOfEvent(events, isPlatformEvent('stop-entered')),
        'stop() must not run before startup has settled'
      );

      assertSingleCleanShutdown(harness, 'SIGINT');
      assertNoLifecycleViolations(harness);
      assertNoErrorOutput(harness);
    } finally {
      harness.dispose();
    }
  });

  it('shuts down immediately for a signal received after startup completes', async () => {
    const harness = new DevRunnerHarness({});
    try {
      await harness.waitFor('the running phase', isPhase('running'));

      harness.signal('SIGTERM');
      const exit = await harness.waitForExit();

      assert.equal(exit.code, 0);
      assert.equal(exit.signal, null);

      const events = harness.received;
      assert.deepEqual(phases(events), ['starting', 'running', 'stopping', 'stopped']);
      assert.equal(
        count(events, isLog(/during startup/)),
        0,
        'a signal after startup must not be deferred'
      );
      assert.ok(
        indexOfEvent(events, isPhase('running')) <
          indexOfEvent(events, isPlatformEvent('stop-entered'))
      );

      assertSingleCleanShutdown(harness, 'SIGTERM');
      assertNoLifecycleViolations(harness);
      assertNoErrorOutput(harness);
    } finally {
      harness.dispose();
    }
  });

  it('runs a single shutdown for multiple signals received during startup', async () => {
    const harness = new DevRunnerHarness({ holdInit: true });
    try {
      await harness.waitFor('the init barrier', isGate('init'));

      // The first and third signals are both SIGTERM and log the same message, so each
      // wait must count notices instead of resolving on the one that already arrived.
      harness.signal('SIGTERM');
      await harness.waitForCount('the first deferred notice', isLog(/during startup/), 1);
      harness.signal('SIGINT');
      await harness.waitForCount('the second deferred notice', isLog(/during startup/), 2);
      harness.signal('SIGTERM');
      await harness.waitForCount('the third deferred notice', isLog(/during startup/), 3);

      assert.equal(count(harness.received, isPlatformEvent('stop-entered')), 0);

      harness.release('init');
      const exit = await harness.waitForExit();

      assert.equal(exit.code, 0);
      assert.equal(exit.signal, null);

      const events = harness.received;
      assert.equal(count(events, isLog(/during startup/)), 3, 'every signal must be recorded');
      assert.equal(count(events, isLog(/^\[CLUE\] Ignoring/)), 0);
      assert.deepEqual(phases(events), ['starting', 'running', 'stopping', 'stopped']);

      // The first signal names the shutdown; cleanup runs exactly once.
      assertSingleCleanShutdown(harness, 'SIGTERM');
      assertNoLifecycleViolations(harness);
      assertNoErrorOutput(harness);
    } finally {
      harness.dispose();
    }
  });

  it('ignores signals that arrive while a shutdown is already in progress', async () => {
    const harness = new DevRunnerHarness({ holdStop: true });
    try {
      await harness.waitFor('the running phase', isPhase('running'));

      harness.signal('SIGTERM');
      await harness.waitFor('the shutdown to start', isPlatformEvent('stop-entered'));

      harness.signal('SIGINT');
      await harness.waitFor('the ignored SIGINT', isLog(/Ignoring SIGINT/));
      harness.signal('SIGTERM');
      await harness.waitFor('the ignored SIGTERM', isLog(/Ignoring SIGTERM/));

      harness.release('stop');
      const exit = await harness.waitForExit();

      assert.equal(exit.code, 0);
      assert.equal(exit.signal, null);

      assertSingleCleanShutdown(harness, 'SIGTERM');
      assertNoLifecycleViolations(harness);
      assertNoErrorOutput(harness);
    } finally {
      harness.dispose();
    }
  });

  it('exits 1 and cleans up when init() fails with a shutdown request pending', async () => {
    const harness = new DevRunnerHarness({ holdInit: true, failInit: true });
    try {
      const gate = await harness.waitFor('the init barrier', isGate('init'));
      assert.equal(gate.state, 'initializing');

      harness.signal('SIGTERM');
      await harness.waitFor('the deferred shutdown notice', isLog(/Received SIGTERM during startup/));

      harness.release('init');
      const exit = await harness.waitForExit();

      // A failed startup keeps exit code 1 even though a signal was pending.
      assert.equal(exit.code, 1);
      assert.equal(exit.signal, null);

      const events = harness.received;
      assert.deepEqual(phases(events), ['starting', 'stopping', 'stopped']);
      assert.equal(count(events, isPlatformEvent('init-rejected')), 1);
      assert.equal(count(events, isPhase('running')), 0, 'the platform must never be reported running');
      assert.equal(count(events, isLog(/^\[CLUE\] Shutting down \(SIGTERM\)/)), 0);

      const rejection = single(events, isPlatformEvent('init-rejected'));
      assert.equal(rejection.state, 'failed');

      // The platform was never started, yet it is still shut down and disposed.
      assertSingleCleanShutdown(harness, 'startup failure');
      assertNoLifecycleViolations(harness);
    } finally {
      harness.dispose();
    }
  });

  it('exits 1 and rolls back when start() fails with a shutdown request pending', async () => {
    const harness = new DevRunnerHarness({ holdStart: true, failStart: true });
    try {
      const gate = await harness.waitFor('the start barrier', isGate('start'));
      assert.equal(gate.state, 'starting');

      harness.signal('SIGTERM');
      await harness.waitFor('the deferred shutdown notice', isLog(/Received SIGTERM during startup/));

      harness.release('start');
      const exit = await harness.waitForExit();

      assert.equal(exit.code, 1);
      assert.equal(exit.signal, null);

      const events = harness.received;
      assert.deepEqual(phases(events), ['starting', 'stopping', 'stopped']);
      assert.equal(count(events, isPlatformEvent('start-rejected')), 1);
      assert.equal(count(events, isPhase('running')), 0, 'the platform must never be reported running');

      assertSingleCleanShutdown(harness, 'startup failure');

      // Modules that were initialized before the failure are rolled back.
      const snapshot = single(events, isSnapshot);
      assert.deepEqual(snapshot.registry, {
        'backend.core': 'disabled',
        'frontend.ui': 'disabled',
        'test.blocker': 'disabled',
      });
      assert.deepEqual(snapshot.modules, {
        'backend.core': 'disposed',
        'frontend.ui': 'disposed',
        'test.blocker': 'failed',
      });

      assertNoLifecycleViolations(harness);
    } finally {
      harness.dispose();
    }
  });
});
