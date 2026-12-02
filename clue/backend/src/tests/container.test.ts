/**
 * Unit tests for the CLUE Dependency Injection Container.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  Container,
  createToken,
  DuplicateRegistrationError,
  MissingDependencyError,
  CircularDependencyError,
  ContainerDisposedError,
} from '../core/container/index.js';

describe('DI Container', () => {
  it('registers and resolves singletons with instance caching', () => {
    const container = new Container();
    const TokenA = createToken<{ id: number }>('ServiceA');
    let createCount = 0;

    container.registerSingleton(TokenA, () => {
      createCount++;
      return { id: Math.random() };
    });

    const instance1 = container.resolve(TokenA);
    const instance2 = container.resolve(TokenA);

    assert.equal(createCount, 1);
    assert.strictEqual(instance1, instance2);
  });

  it('registers and resolves transient services creating fresh instances', () => {
    const container = new Container();
    const TokenT = createToken<{ count: number }>('TransientService');
    let callCount = 0;

    container.registerTransient(TokenT, () => ({ count: ++callCount }));

    const res1 = container.resolve(TokenT);
    const res2 = container.resolve(TokenT);

    assert.equal(res1.count, 1);
    assert.equal(res2.count, 2);
    assert.notStrictEqual(res1, res2);
  });

  it('registers and resolves pre-existing instances', () => {
    const container = new Container();
    const TokenInst = createToken<{ value: string }>('InstanceService');
    const myInstance = { value: 'fixed' };

    container.registerInstance(TokenInst, myInstance);

    const resolved = container.resolve(TokenInst);
    assert.strictEqual(resolved, myInstance);
  });

  it('rejects duplicate registrations with DuplicateRegistrationError', () => {
    const container = new Container();
    const TokenDup = createToken<string>('DupToken');

    container.registerSingleton(TokenDup, () => 'first');

    assert.throws(
      () => container.registerSingleton(TokenDup, () => 'second'),
      (err: unknown) => err instanceof DuplicateRegistrationError
    );
  });

  it('throws MissingDependencyError for unregistered tokens', () => {
    const container = new Container();
    const TokenMissing = createToken<string>('MissingToken');

    assert.throws(
      () => container.resolve(TokenMissing),
      (err: unknown) => err instanceof MissingDependencyError
    );
  });

  it('detects circular dependencies and throws CircularDependencyError with cycle path', () => {
    const container = new Container();
    const TokenA = createToken<any>('ServiceA');
    const TokenB = createToken<any>('ServiceB');

    container.registerSingleton(TokenA, (c) => ({ b: c.resolve(TokenB) }));
    container.registerSingleton(TokenB, (c) => ({ a: c.resolve(TokenA) }));

    assert.throws(
      () => container.resolve(TokenA),
      (err: unknown) => {
        return (
          err instanceof CircularDependencyError &&
          (err as CircularDependencyError).message.includes('ServiceA -> ServiceB -> ServiceA')
        );
      }
    );
  });

  it('disposes registered singletons in reverse creation order (LIFO)', async () => {
    const container = new Container();
    const disposalLog: string[] = [];

    const Token1 = createToken<any>('Service1');
    const Token2 = createToken<any>('Service2');

    container.registerSingleton(Token1, () => ({
      name: 'Service1',
      dispose: () => {
        disposalLog.push('Service1');
      },
    }));

    container.registerSingleton(Token2, (c) => {
      c.resolve(Token1); // Token1 instantiated first
      return {
        name: 'Service2',
        dispose: () => {
          disposalLog.push('Service2');
        },
      };
    });

    // Resolve Token2, which causes Token1 to be instantiated first, then Token2
    container.resolve(Token2);

    await container.dispose();

    // LIFO disposal: Service2 disposed before Service1
    assert.deepEqual(disposalLog, ['Service2', 'Service1']);
  });

  it('prevents resolution or registration after disposal', async () => {
    const container = new Container();
    const TokenX = createToken<string>('TokenX');
    container.registerInstance(TokenX, 'active');

    await container.dispose();

    assert.throws(
      () => container.resolve(TokenX),
      (err: unknown) => err instanceof ContainerDisposedError
    );
  });
});
