/**
 * Runtime validation schemas for event envelopes using Zod.
 */

import { z } from 'zod';

export const eventPrioritySchema = z.enum(['low', 'normal', 'high', 'critical']);

export const eventEnvelopeSchema = z.object({
  id: z.string().uuid('Event id must be a valid UUID'),
  topic: z.string().min(1, 'Event topic must not be empty'),
  source: z.string().min(1, 'Event source must not be empty'),
  timestamp: z.number().int().positive('Event timestamp must be a positive integer'),
  priority: eventPrioritySchema.default('normal'),
  correlationId: z.string().min(1, 'Correlation id must not be empty').optional(),
  payload: z.unknown(),
});

export type EventEnvelopeSchema = z.infer<typeof eventEnvelopeSchema>;
export type EventPrioritySchema = z.infer<typeof eventPrioritySchema>;
