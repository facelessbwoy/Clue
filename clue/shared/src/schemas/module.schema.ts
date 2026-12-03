/**
 * Runtime validation schemas for module contracts using Zod.
 */

import { z } from 'zod';
import { asModuleId, asSemVer } from '../types/identifiers.js';
import { timestampSchema } from './timestamp.schema.js';

export const semverRegex = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export const moduleKindSchema = z.enum([
  'frontend',
  'backend',
  'shared',
  'infrastructure',
  'plugin',
]);

export const moduleCapabilitySchema = z.object({
  name: z.string().min(1, 'Capability name must not be empty'),
  version: z.string().min(1, 'Capability version must not be empty'),
  description: z.string().optional(),
});

export const moduleMetadataSchema = z.object({
  id: z.string().min(1, 'Module id must not be empty').transform(asModuleId),
  name: z.string().min(1, 'Module name must not be empty'),
  version: z
    .string()
    .regex(semverRegex, 'Version must be a valid Semantic Version (e.g. 1.0.0)')
    .transform(asSemVer),
  kind: moduleKindSchema,
  description: z.string(),
  // Required and read-only, exactly as declared by ModuleMetadata.
  capabilities: z.array(moduleCapabilitySchema).readonly(),
  dependencies: z.array(z.string()).readonly(),
});

export const moduleRegistrationStatusSchema = z.enum(['registered', 'active', 'disabled']);

export const moduleRegistrationSchema = z.object({
  metadata: moduleMetadataSchema,
  registeredAt: timestampSchema('registeredAt must be a positive integer'),
  status: moduleRegistrationStatusSchema,
});

export type ModuleMetadataSchema = z.infer<typeof moduleMetadataSchema>;
export type ModuleRegistrationSchema = z.infer<typeof moduleRegistrationSchema>;
