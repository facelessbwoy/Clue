/**
 * Container-specific errors for CLUE dependency injection.
 */

import { ClueError, ErrorCode } from '@clue/shared';

export class ContainerError extends ClueError {
  constructor(message: string, details?: Record<string, unknown>) {
    super({
      code: ErrorCode.INTERNAL_ERROR,
      category: 'system',
      message,
      ...(details !== undefined ? { details } : {}),
    });
    this.name = 'ContainerError';
  }
}

export class DuplicateRegistrationError extends ContainerError {
  constructor(token: string) {
    super(`Service token '${token}' is already registered in the container`, { token });
    this.name = 'DuplicateRegistrationError';
  }
}

export class MissingDependencyError extends ContainerError {
  constructor(token: string, contextChain?: string[]) {
    const chainMsg = contextChain && contextChain.length > 0
      ? ` while resolving [${contextChain.join(' -> ')}]`
      : '';
    super(`Service token '${token}' is not registered${chainMsg}`, {
      token,
      ...(contextChain ? { contextChain } : {}),
    });
    this.name = 'MissingDependencyError';
  }
}

export class CircularDependencyError extends ContainerError {
  constructor(token: string, cyclePath: string[]) {
    super(`Circular dependency detected: ${cyclePath.join(' -> ')} -> ${token}`, {
      token,
      cyclePath: [...cyclePath, token],
    });
    this.name = 'CircularDependencyError';
  }
}

export class ContainerDisposedError extends ContainerError {
  constructor() {
    super('Cannot perform operations on a disposed DI container');
    this.name = 'ContainerDisposedError';
  }
}
