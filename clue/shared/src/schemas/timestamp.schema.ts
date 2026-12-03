/**
 * Canonical runtime constraint for the `Timestamp` brand.
 */

import { z } from 'zod';
import { asTimestamp } from '../types/identifiers.js';

/**
 * Validates a `Timestamp`: epoch milliseconds as a positive integer.
 *
 * Every contract schema must validate timestamp fields through this factory so the
 * static `Timestamp` brand and the runtime constraint cannot drift apart. The
 * returned schema produces a `Timestamp`.
 */
export function timestampSchema(message = 'Timestamp must be a positive integer') {
  return z.number().int().positive(message).transform(asTimestamp);
}
