/**
 * Common identifiers for the CLUE platform.
 */

declare const BrandSymbol: unique symbol;
export type Brand<T, B> = T & { readonly [BrandSymbol]: B };

export type UUID = Brand<string, 'UUID'>;
export type CorrelationId = Brand<string, 'CorrelationId'>;
export type EntityId = Brand<string, 'EntityId'>;
export type SemVer = Brand<string, 'SemVer'>;
export type ModuleId = Brand<string, 'ModuleId'>;

export type Timestamp = number;

export function asUUID(value: string): UUID {
  return value as UUID;
}

export function asCorrelationId(value: string): CorrelationId {
  return value as CorrelationId;
}

export function asEntityId(value: string): EntityId {
  return value as EntityId;
}

export function asSemVer(value: string): SemVer {
  return value as SemVer;
}

export function asModuleId(value: string): ModuleId {
  return value as ModuleId;
}
