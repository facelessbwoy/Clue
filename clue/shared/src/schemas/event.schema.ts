/**
 * Runtime validation schemas for event envelopes using Zod.
 */

import { z } from 'zod';
import { asCorrelationId, asUUID } from '../types/identifiers.js';
import { timestampSchema } from './timestamp.schema.js';

export const eventPrioritySchema = z.enum(['low', 'normal', 'high', 'critical']);

export const eventEnvelopeSchema = z
  .object({
    id: z.string().uuid('Event id must be a valid UUID').transform(asUUID),
    topic: z.string().min(1, 'Event topic must not be empty'),
    source: z.string().min(1, 'Event source must not be empty'),
    timestamp: timestampSchema('Event timestamp must be a positive integer'),
    // Required, exactly as declared by EventEnvelope.
    priority: eventPrioritySchema,
    correlationId: z
      .string()
      .min(1, 'Correlation id must not be empty')
      .transform(asCorrelationId)
      .optional(),
    payload: z.unknown(),
  })
  .superRefine((value, ctx) => {
    // `z.unknown()` accepts a missing key, but EventEnvelope.payload is required.
    if (!('payload' in value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['payload'],
        message: 'Event payload is required',
      });
    }
  });

export type EventEnvelopeSchema = z.infer<typeof eventEnvelopeSchema>;
export type EventPrioritySchema = z.infer<typeof eventPrioritySchema>;
