// Date math lives in code, never in the model. Everything here is
// pure and timezone-explicit: no ambient `new Date()`, no timezone library —
// Intl.DateTimeFormat does the zone work.
export const DAY_MS = 86_400_000

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0')
}

export type YMD = { year: number; month: number; day: number }

export type WallClock = YMD & { hour: number; minute: number; second: number }

// Guess the UTC instant by treating the wall-clock time as UTC, then correct
// by the zone offset in force. The offset is read twice: at the guess, and
// again at the corrected instant. A single pass is wrong on a transition day
// when the guess and the real instant sit on opposite sides of the change.
export function offsetMinutesAt(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(new Date(utcMs))
  const tzName = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+00:00'
  const m = tzName.match(/GMT([+-])(\d{2}):(\d{2})/)
  if (!m) return 0
  const sign = m[1] === '-' ? -1 : 1
  return sign * (Number(m[2]) * 60 + Number(m[3]))
}

export function zonedWallTimeToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string, s = 0): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s)
  const first = guess - offsetMinutesAt(guess, tz) * 60_000
  return new Date(guess - offsetMinutesAt(first, tz) * 60_000)
}

export function zonedWallClock(date: Date, tz: string): WallClock & { weekday: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)!.value
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    second: Number(get('second')),
    weekday: WEEKDAYS[get('weekday')],
  }
}

// Day-granularity arithmetic off a UTC-noon anchor, so a DST transition
// inside the span can't perturb it.
export function dayNumber(ymd: YMD): number {
  return Math.round(Date.UTC(ymd.year, ymd.month - 1, ymd.day, 12) / DAY_MS)
}

export function addDays(ymd: YMD, days: number): YMD {
  const d = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day, 12) + days * DAY_MS)
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }
}

export function weekdayOf(ymd: YMD): number {
  return new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day, 12)).getUTCDay()
}

export function zonedToday(tz: string, now: Date): YMD {
  const { year, month, day } = zonedWallClock(now, tz)
  return { year, month, day }
}

export function zonedTodayMonday(tz: string, now: Date): YMD {
  return mondayOf(zonedToday(tz, now))
}

function mondayOf(ymd: YMD): YMD {
  const wd = weekdayOf(ymd)
  return addDays(ymd, wd === 0 ? -6 : 1 - wd)
}

export function ymdString(ymd: YMD): string {
  return `${pad(ymd.year, 4)}-${pad(ymd.month)}-${pad(ymd.day)}`
}

// "YYYY-MM-DDTHH:MM:SS" in tz, no offset: the form google-calendar-mcp's
// list-events wants alongside a separate timeZone argument.
export function naiveLocalIso(date: Date, tz: string): string {
  const w = zonedWallClock(date, tz)
  return `${ymdString(w)}T${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}`
}

// "2026-10-15T12:00:00-05:00": local wall-clock time plus the offset in force
// at that instant — the form the event proposals carry.
export function offsetIso(date: Date, tz: string): string {
  const offset = offsetMinutesAt(date.getTime(), tz)
  const sign = offset < 0 ? '-' : '+'
  const abs = Math.abs(offset)
  return `${naiveLocalIso(date, tz)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

// Like zonedWallTimeToUtc, but refuses an hour/minute that is out of range or
// that does not exist on that day (the spring-forward gap) rather than
// silently shifting it.
export function localTimeToUtc(day: YMD, hour: number, minute: number, tz: string): Date {
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error(`dates: invalid time ${hour}:${minute}`)
  }
  const utc = zonedWallTimeToUtc(day.year, day.month, day.day, hour, minute, tz)
  const back = zonedWallClock(utc, tz)
  if (back.hour !== hour || back.minute !== minute || back.day !== day.day) {
    throw new Error(`dates: ${ymdString(day)} ${pad(hour)}:${pad(minute)} does not exist in ${tz} (clock change)`)
  }
  return utc
}

// "Thu 2026-10-15 12:00" in tz.
export function formatLocal(date: Date, tz: string): string {
  const w = zonedWallClock(date, tz)
  return `${WEEKDAY_SHORT[w.weekday]} ${ymdString(w)} ${pad(w.hour)}:${pad(w.minute)}`
}

export type WorkingHours = { startHour: number; endHour: number; days: readonly number[] }

export const DEFAULT_WORKING_HOURS: WorkingHours = { startHour: 9, endHour: 17, days: [1, 2, 3, 4, 5] }

export type DayPart = 'morning' | 'afternoon' | 'any'

// Morning ends and afternoon starts at noon; both are clipped to working hours.
export function partWindow(part: DayPart, hours: WorkingHours = DEFAULT_WORKING_HOURS): { startHour: number; endHour: number } {
  if (part === 'morning') return { startHour: hours.startHour, endHour: Math.min(12, hours.endHour) }
  if (part === 'afternoon') return { startHour: Math.max(12, hours.startHour), endHour: hours.endHour }
  return { startHour: hours.startHour, endHour: hours.endHour }
}

export type DateRange = { start: YMD; end: YMD }

const NAMED_WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
}

const ACCEPTED = 'an ISO date (YYYY-MM-DD), "today", "tomorrow", a weekday ("thursday", "next thursday"), "this week" or "next week"'

// Resolves a human date reference to an inclusive range of calendar days.
// - bare or "this" weekday: the first such day on or after today
// - "next <weekday>": that weekday in the following Monday–Sunday week
// - "this week" / "next week": Monday–Sunday
// Anything else throws, so the model sees an error and asks or retries
// instead of the code guessing.
export function resolveRange(ref: string, today: YMD): DateRange {
  const text = ref.trim().toLowerCase().replace(/\s+/g, ' ')

  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (iso) {
    const ymd = { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) }
    if (ymdString(addDays(ymd, 0)) !== text) throw new Error(`dates: "${ref}" is not a real calendar date`)
    return { start: ymd, end: ymd }
  }

  if (text === 'today') return { start: today, end: today }
  if (text === 'tomorrow') return { start: addDays(today, 1), end: addDays(today, 1) }
  if (text === 'this week') return { start: mondayOf(today), end: addDays(mondayOf(today), 6) }
  if (text === 'next week') return { start: addDays(mondayOf(today), 7), end: addDays(mondayOf(today), 13) }

  const m = text.match(/^(?:(this|next) )?([a-z]+)$/)
  const target = m ? NAMED_WEEKDAYS[m[2]] : undefined
  if (m && target !== undefined) {
    let day: YMD
    if (m[1] === 'next') {
      day = addDays(mondayOf(today), 7 + ((target + 6) % 7))
    } else {
      day = addDays(today, (target - weekdayOf(today) + 7) % 7)
    }
    return { start: day, end: day }
  }

  throw new Error(`dates: could not understand "${ref}" — use ${ACCEPTED}`)
}
