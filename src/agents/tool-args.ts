import { z } from 'zod'

// Local models often fill an optional argument with a placeholder ("", "None",
// "null", "N/A") instead of leaving it out. Treat those as not provided; a malformed
// value still fails its own schema.
const PLACEHOLDER = /^(|none|null|n\/a|undefined)$/i

export function optional<T extends z.ZodType>(schema: T) {
  return z.preprocess((v) => (v === null || (typeof v === 'string' && PLACEHOLDER.test(v.trim())) ? undefined : v), schema.optional())
}
