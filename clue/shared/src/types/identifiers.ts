/**
 * Common identifiers for the CLUE platform.
 */

declare const BrandSymbol: unique symbol;

/**
 * Phantom marker carrying a brand name.
 *
 * Declared as a named interface (rather than an inline object type) so declaration
 * emit can reference it from inferred types, such as the output types of Zod schemas.
 */
export interface BrandMarker<B> {
  readonly [BrandSymbol]: B;
}

export type Brand<T, B> = T & BrandMarker<B>;

export type UUID = Brand<string, 'UUID'>;
export type CorrelationId = Brand<string, 'CorrelationId'>;
export type EntityId = Brand<string, 'EntityId'>;
export type SemVer = Brand<string, 'SemVer'>;
export type ModuleId = Brand<string, 'ModuleId'>;

/**
 * Point in time expressed as epoch milliseconds.
 *
 * The brand marks a number as a validated timestamp. The runtime constraint
 * (positive integer) is stated exactly once, by `timestampSchema`, which every
 * contract schema uses for timestamp fields.
 */
export type Timestamp = Brand<number, 'Timestamp'>;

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

export function asTimestamp(value: number): Timestamp {
  return value as Timestamp;
}
