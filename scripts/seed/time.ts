// Shared by the seed scripts and their tests. The zone math itself lives in
// src/agents/dates.ts (the agents need it too); this file adds the seed-only
// email rebasing on top.
import {
  addDays,
  dayNumber,
  zonedToday,
  zonedWallClock,
  zonedWallTimeToUtc,
} from '../../src/agents/dates.js'

export {
  DAY_MS,
  addDays,
  offsetMinutesAt,
  pad,
  zonedToday,
  zonedTodayMonday,
  zonedWallClock,
  zonedWallTimeToUtc,
  type WallClock,
  type YMD,
} from '../../src/agents/dates.js'

export type RebaseableEmail = { date: string }

// Shifts every message by the same whole number of days so the newest one
// lands on the day before `now` (in tz). Each message keeps its local
// wall-clock time, and its UTC offset is recomputed for the new date, so a
// DST change between the authored week and the seeded week doesn't move it.
// Only headers move — body text refers to fixed project dates.
export function rebaseEmailDates<T extends RebaseableEmail>(emails: T[], now: Date, tz: string): T[] {
  if (emails.length === 0) return []
  const local = emails.map((e) => zonedWallClock(new Date(e.date), tz))
  const newest = Math.max(...local.map(dayNumber))
  const shift = dayNumber(addDays(zonedToday(tz, now), -1)) - newest
  return emails.map((e, i) => {
    const w = local[i]
    const target = addDays(w, shift)
    const date = zonedWallTimeToUtc(target.year, target.month, target.day, w.hour, w.minute, tz, w.second)
    return { ...e, date: date.toISOString() }
  })
}
