/**
 * Module Registry implementation conforming to @clue/shared contracts.
 */

import {
  moduleMetadataSchema,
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
    if (this.registrations.has(metadata.id)) {
      throw new ClueError({
        code: ErrorCode.MODULE_ALREADY_REGISTERED,
        category: 'contract',
        message: `Module with ID '${metadata.id}' is already registered`,
        details: { moduleId: metadata.id },
      });
    }

    const registration: ModuleRegistration = {
      metadata,
      registeredAt: Date.now(),
      status: 'registered',
    };

    this.registrations.set(metadata.id, registration);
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
