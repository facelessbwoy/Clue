/**
 * Lightweight, strictly typed Dependency Injection Container for CLUE.
 */

import {
  type ServiceFactory,
  type ServiceRegistration,
  type ServiceToken,
  isDisposable,
} from './registration.js';
import {
  CircularDependencyError,
  ContainerDisposedError,
  DuplicateRegistrationError,
  MissingDependencyError,
} from './errors.js';

export interface IContainer {
  registerSingleton<T>(token: ServiceToken<T> | string, factory: ServiceFactory<T, IContainer>): this;
  registerTransient<T>(token: ServiceToken<T> | string, factory: ServiceFactory<T, IContainer>): this;
  registerInstance<T>(token: ServiceToken<T> | string, instance: T): this;
  resolve<T>(token: ServiceToken<T> | string): T;
  has(token: ServiceToken<unknown> | string): boolean;
  dispose(): Promise<void>;
}

export class Container implements IContainer {
  private readonly registrations = new Map<string, ServiceRegistration<unknown, IContainer>>();
  private readonly singletons = new Map<string, unknown>();
  private readonly resolutionStack: string[] = [];
  private readonly instantiatedSingletonsOrder: unknown[] = [];
  private isDisposed = false;

  registerSingleton<T>(
    token: ServiceToken<T> | string,
    factory: ServiceFactory<T, IContainer>
  ): this {
    this.assertNotDisposed();
    this.assertNotRegistered(token);

    this.registrations.set(token, {
      token,
      lifetime: 'singleton',
      factory: factory as ServiceFactory<unknown, IContainer>,
    });
    return this;
  }

  registerTransient<T>(
    token: ServiceToken<T> | string,
    factory: ServiceFactory<T, IContainer>
  ): this {
    this.assertNotDisposed();
    this.assertNotRegistered(token);

    this.registrations.set(token, {
      token,
      lifetime: 'transient',
      factory: factory as ServiceFactory<unknown, IContainer>,
    });
    return this;
  }

  registerInstance<T>(token: ServiceToken<T> | string, instance: T): this {
    this.assertNotDisposed();
    this.assertNotRegistered(token);

    this.registrations.set(token, {
      token,
      lifetime: 'instance',
      instance,
    });
    this.singletons.set(token, instance);
    this.instantiatedSingletonsOrder.push(instance);
    return this;
  }

  resolve<T>(token: ServiceToken<T> | string): T {
    this.assertNotDisposed();

    const registration = this.registrations.get(token);
    if (!registration) {
      throw new MissingDependencyError(token, [...this.resolutionStack]);
    }

    // Check if singleton is already cached
    if (registration.lifetime === 'singleton' || registration.lifetime === 'instance') {
      if (this.singletons.has(token)) {
        return this.singletons.get(token) as T;
      }
    }

    // Detect circular resolution
    if (this.resolutionStack.includes(token)) {
      throw new CircularDependencyError(token, [...this.resolutionStack]);
    }

    this.resolutionStack.push(token);

    try {
      if (!registration.factory) {
        throw new MissingDependencyError(token, [...this.resolutionStack]);
      }

      const instance = registration.factory(this) as T;

      if (registration.lifetime === 'singleton') {
        this.singletons.set(token, instance);
        this.instantiatedSingletonsOrder.push(instance);
      }

      return instance;
    } finally {
      this.resolutionStack.pop();
    }
  }

  has(token: ServiceToken<unknown> | string): boolean {
    return this.registrations.has(token);
  }

  async dispose(): Promise<void> {
    if (this.isDisposed) {
      return;
    }

    this.isDisposed = true;

    // Dispose instantiated singletons in reverse creation order (LIFO)
    const instancesToDispose = [...this.instantiatedSingletonsOrder].reverse();

    for (const instance of instancesToDispose) {
      if (isDisposable(instance)) {
        try {
          await instance.dispose();
        } catch (error) {
          // Log or capture disposal error, continue with remaining singletons
          console.error(`[Container] Error during service disposal:`, error);
        }
      }
    }

    this.singletons.clear();
    this.registrations.clear();
    this.instantiatedSingletonsOrder.length = 0;
  }

  private assertNotDisposed(): void {
    if (this.isDisposed) {
      throw new ContainerDisposedError();
    }
  }

  private assertNotRegistered(token: string): void {
    if (this.registrations.has(token)) {
      throw new DuplicateRegistrationError(token);
    }
  }
}
