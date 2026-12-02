/**
 * Deterministic dependency resolver and topological sorter for CLUE modules.
 */

import { ClueError, ErrorCode } from '@clue/shared';
import type { IClueModule } from './module-contract.js';

export class DependencyResolver {
  /**
   * Sorts modules in dependency order (dependencies precede dependents)
   * while detecting missing dependencies and circular dependency cycles.
   */
  static resolveOrder(modules: ReadonlyArray<IClueModule>): IClueModule[] {
    const moduleMap = new Map<string, IClueModule>();
    for (const mod of modules) {
      moduleMap.set(mod.metadata.id, mod);
    }

    // 1. Check for missing internal dependencies
    for (const mod of modules) {
      for (const depId of mod.metadata.dependencies) {
        // Platform packages like '@clue/shared' are runtime base packages, not registered modules
        if (depId === '@clue/shared') {
          continue;
        }

        if (!moduleMap.has(depId)) {
          throw new ClueError({
            code: ErrorCode.MODULE_NOT_FOUND,
            category: 'contract',
            message: `Module '${mod.metadata.id}' declares missing dependency '${depId}'`,
            details: {
              moduleId: mod.metadata.id,
              missingDependency: depId,
            },
          });
        }
      }
    }

    // 2. Detect circular dependencies via Depth-First Search
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const cycleStack: string[] = [];

    function detectCycle(currentId: string): void {
      if (visiting.has(currentId)) {
        const cycleStartIndex = cycleStack.indexOf(currentId);
        const fullCycle = [...cycleStack.slice(cycleStartIndex), currentId];
        throw new ClueError({
          code: ErrorCode.CONTRACT_VIOLATION,
          category: 'contract',
          message: `Circular module dependency detected: ${fullCycle.join(' -> ')}`,
          details: { cycle: fullCycle },
        });
      }

      if (visited.has(currentId)) {
        return;
      }

      visiting.add(currentId);
      cycleStack.push(currentId);

      const mod = moduleMap.get(currentId);
      if (mod) {
        for (const depId of mod.metadata.dependencies) {
          if (moduleMap.has(depId)) {
            detectCycle(depId);
          }
        }
      }

      visiting.delete(currentId);
      cycleStack.pop();
      visited.add(currentId);
    }

    for (const mod of modules) {
      if (!visited.has(mod.metadata.id)) {
        detectCycle(mod.metadata.id);
      }
    }

    // 3. Perform topological sort (Kahn's Algorithm)
    // inDegree: count of dependencies that must start before this module
    const inDegree = new Map<string, number>();
    const dependentsMap = new Map<string, string[]>();

    for (const mod of modules) {
      const id = mod.metadata.id;
      inDegree.set(id, 0);
      dependentsMap.set(id, []);
    }

    for (const mod of modules) {
      const id = mod.metadata.id;
      for (const depId of mod.metadata.dependencies) {
        if (moduleMap.has(depId)) {
          // depId must start before id
          inDegree.set(id, (inDegree.get(id) ?? 0) + 1);
          dependentsMap.get(depId)!.push(id);
        }
      }
    }

    // Queue of modules with 0 dependencies remaining
    const queue: string[] = [];
    for (const [id, degree] of inDegree.entries()) {
      if (degree === 0) {
        queue.push(id);
      }
    }

    const orderedIds: string[] = [];

    while (queue.length > 0) {
      const currentId = queue.shift()!;
      orderedIds.push(currentId);

      const dependents = dependentsMap.get(currentId) ?? [];
      for (const dependentId of dependents) {
        const newDegree = (inDegree.get(dependentId) ?? 1) - 1;
        inDegree.set(dependentId, newDegree);
        if (newDegree === 0) {
          queue.push(dependentId);
        }
      }
    }

    if (orderedIds.length !== modules.length) {
      throw new ClueError({
        code: ErrorCode.CONTRACT_VIOLATION,
        category: 'contract',
        message: 'Topological sort failed to resolve all module dependencies',
      });
    }

    return orderedIds.map((id) => moduleMap.get(id)!);
  }
}
