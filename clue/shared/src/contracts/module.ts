/**
 * Module metadata and registry contracts for CLUE.
 */

import type { ModuleId, SemVer, Timestamp } from '../types/identifiers.js';

export type ModuleKind = 'frontend' | 'backend' | 'shared' | 'infrastructure' | 'plugin';

export interface ModuleCapability {
  readonly name: string;
  readonly version: string;
  readonly description?: string | undefined;
}

export interface ModuleMetadata {
  readonly id: ModuleId;
  readonly name: string;
  readonly version: SemVer;
  readonly kind: ModuleKind;
  readonly description: string;
  readonly capabilities: ReadonlyArray<ModuleCapability>;
  readonly dependencies: ReadonlyArray<string>;
}

export type ModuleRegistrationStatus = 'registered' | 'active' | 'disabled';

export interface ModuleRegistration {
  readonly metadata: ModuleMetadata;
  readonly registeredAt: Timestamp;
  readonly status: ModuleRegistrationStatus;
}

export interface ModuleRegistryContract {
  register(metadata: ModuleMetadata): Promise<ModuleRegistration>;
  get(id: ModuleId): ModuleRegistration | undefined;
  list(): ReadonlyArray<ModuleRegistration>;
  has(id: ModuleId): boolean;
}
