/**
 * Module Registry implementation conforming to @clue/shared contracts.
 */

import {
  moduleMetadataSchema,
  asTimestamp,
  ClueError,
  ErrorCode,
  type ModuleId,
  type ModuleMetadata,
  type ModuleRegistration,
  type ModuleRegistryContract,
} from '@clue/shared';

export class ModuleRegistry implements ModuleRegistryContract {
  private readonly registrations = new Map<ModuleId, ModuleRegistration>();

  async register(metadata: ModuleMetadata): Promise<ModuleRegistration> {
    // 1. Validate metadata against the canonical schema
    const validation = moduleMetadataSchema.safeParse(metadata);
    if (!validation.success) {
      throw new ClueError({
        code: ErrorCode.VALIDATION_ERROR,
        category: 'validation',
        message: `Invalid module metadata: ${validation.error.issues.map((i) => i.message).join(', ')}`,
        details: { issues: validation.error.issues },
      });
    }

    // 2. Reject duplicates
    const id = validation.data.id;
    if (this.registrations.has(id)) {
      throw new ClueError({
        code: ErrorCode.MODULE_ALREADY_REGISTERED,
        category: 'contract',
        message: `Module with ID '${id}' is already registered`,
        details: { moduleId: id },
      });
    }

    const registration: ModuleRegistration = {
      // Store the parsed value rather than the caller's object: it carries the
      // canonical branded fields and frozen collections, so the registry entry
      // cannot be changed after validation.
      metadata: validation.data,
      registeredAt: asTimestamp(Date.now()),
      status: 'registered',
    };

    this.registrations.set(id, registration);
    return registration;
  }

  get(id: ModuleId): ModuleRegistration | undefined {
    return this.registrations.get(id);
  }

  list(): ReadonlyArray<ModuleRegistration> {
    return Array.from(this.registrations.values());
  }

  has(id: ModuleId): boolean {
    return this.registrations.has(id);
  }

  updateStatus(id: ModuleId, status: ModuleRegistration['status']): boolean {
    const existing = this.registrations.get(id);
    if (!existing) {
      throw new ClueError({
        code: ErrorCode.MODULE_NOT_FOUND,
        category: 'contract',
        message: `Cannot update status for module '${id}': not found in registry`,
        details: { moduleId: id, targetStatus: status },
      });
    }

    this.registrations.set(id, {
      ...existing,
      status,
    });
    return true;
  }

  clear(): void {
    this.registrations.clear();
  }
}
