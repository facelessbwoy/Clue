/**
 * Service registration definitions and typed tokens for the CLUE DI container.
 */

export type ServiceLifetime = 'singleton' | 'transient' | 'instance';

export type ServiceToken<T> = string & { readonly __type?: T };

export function createToken<T>(name: string): ServiceToken<T> {
  return name as ServiceToken<T>;
}

export interface Disposable {
  dispose(): Promise<void> | void;
}

export function isDisposable(obj: unknown): obj is Disposable {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    'dispose' in obj &&
    typeof (obj as { dispose: unknown }).dispose === 'function'
  );
}

export type ServiceFactory<T, C> = (container: C) => T;

export interface ServiceRegistration<T, C> {
  readonly token: string;
  readonly lifetime: ServiceLifetime;
  readonly factory?: ServiceFactory<T, C> | undefined;
  readonly instance?: T | undefined;
}

export interface DisposalFailure {
  readonly token?: string | undefined;
  readonly instance: unknown;
  readonly error: unknown;
  readonly timestamp: number;
}

export type DisposalErrorReporter = (failure: DisposalFailure) => void;
