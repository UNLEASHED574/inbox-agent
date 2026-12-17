import type { CalendarEvent } from './calendar-events.js'
import { DEFAULT_WORKING_HOURS, addDays, dayNumber, partWindow, weekdayOf, zonedWallTimeToUtc, type DayPart, type WorkingHours, type YMD } from './dates.js'

export type FreeSlot = { start: Date; end: Date; minutes: number }

export type FreeSlotOptions = {
  events: CalendarEvent[]
  // Inclusive calendar days in tz.
  rangeStart: YMD
  rangeEnd: YMD
  tz: string
  part?: DayPart
  minutes?: number
  hours?: WorkingHours
  // When set, time before it is never offered ("free today" at 3pm).
  now?: Date
}

const MAX_RANGE_DAYS = 31
const MINUTE_MS = 60_000

type Interval = [number, number]

// Deterministic: the model never computes availability. Returns maximal free
// gaps inside each working day, not chopped into duration-sized pieces, so
// the caller can still see that "Wednesday 12:00-17:00" is one long block.
// Cancelled, declined and transparent ("free") events don't block; an all-day
// event blocks the whole day unless it is transparent — a wrong "free" is
// worse than a missing slot.
export function findFreeSlots(opts: FreeSlotOptions): FreeSlot[] {
  const { tz } = opts
  const minutes = opts.minutes ?? 30
  const hours = opts.hours ?? DEFAULT_WORKING_HOURS
  const window = partWindow(opts.part ?? 'any', hours)

  const dayCount = dayNumber(opts.rangeEnd) - dayNumber(opts.rangeStart) + 1
  if (dayCount < 1) throw new Error('free-slots: range ends before it starts')
  if (dayCount > MAX_RANGE_DAYS) throw new Error(`free-slots: range of ${dayCount} days is too long (max ${MAX_RANGE_DAYS})`)

  const busy: Interval[] = opts.events
    .filter((e) => !e.cancelled && !e.declined && !e.transparent)
    .map((e): Interval => [e.start.getTime(), e.end.getTime()])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0])

  const slots: FreeSlot[] = []
  for (let i = 0; i < dayCount; i++) {
    const day = addDays(opts.rangeStart, i)
    if (!hours.days.includes(weekdayOf(day))) continue

    let lo = zonedWallTimeToUtc(day.year, day.month, day.day, window.startHour, 0, tz).getTime()
    const hi = zonedWallTimeToUtc(day.year, day.month, day.day, window.endHour, 0, tz).getTime()
    if (opts.now) lo = Math.max(lo, opts.now.getTime())
    if (hi <= lo) continue

    let cursor = lo
    for (const [s, e] of busy) {
      if (e <= cursor) continue
      if (s >= hi) break
      if (s > cursor) pushGap(slots, cursor, s, minutes)
      cursor = Math.max(cursor, e)
      if (cursor >= hi) break
    }
    if (cursor < hi) pushGap(slots, cursor, hi, minutes)
  }
  return slots
}

// True when part of what was asked for lies before `now`. findFreeSlots leaves
// that time out, which reads as "busy" unless the caller says why.
export function excludesPastTime(opts: Pick<FreeSlotOptions, 'rangeStart' | 'rangeEnd' | 'tz' | 'part' | 'hours' | 'now'>): boolean {
  if (!opts.now) return false
  const hours = opts.hours ?? DEFAULT_WORKING_HOURS
  const window = partWindow(opts.part ?? 'any', hours)
  const dayCount = dayNumber(opts.rangeEnd) - dayNumber(opts.rangeStart) + 1

  for (let i = 0; i < dayCount; i++) {
    const day = addDays(opts.rangeStart, i)
    if (!hours.days.includes(weekdayOf(day))) continue
    // The first working day starts earliest, so it alone decides.
    return zonedWallTimeToUtc(day.year, day.month, day.day, window.startHour, 0, opts.tz).getTime() < opts.now.getTime()
  }
  return false
}

function pushGap(slots: FreeSlot[], start: number, end: number, minutes: number): void {
  const length = Math.round((end - start) / MINUTE_MS)
  if (length >= minutes) slots.push({ start: new Date(start), end: new Date(end), minutes: length })
}
