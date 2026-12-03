/**
 * Runtime validation schemas for health reports using Zod.
 */

import { z } from 'zod';
import { timestampSchema } from './timestamp.schema.js';

export const healthStatusSchema = z.enum(['healthy', 'degraded', 'unhealthy']);

export const componentHealthSchema = z.object({
  name: z.string().min(1, 'Component name must not be empty'),
  status: healthStatusSchema,
  timestamp: timestampSchema('Component timestamp must be a positive integer'),
  message: z.string().optional(),
  latencyMs: z.number().nonnegative().optional(),
});

export const systemHealthReportSchema = z.object({
  status: healthStatusSchema,
  timestamp: timestampSchema('Report timestamp must be a positive integer'),
  uptimeSeconds: z.number().nonnegative(),
  components: z.record(z.string(), componentHealthSchema),
});

export type ComponentHealthSchema = z.infer<typeof componentHealthSchema>;
export type SystemHealthReportSchema = z.infer<typeof systemHealthReportSchema>;
