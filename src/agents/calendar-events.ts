import { ListEventsResponse, type CalendarEventRaw } from '../schemas.js'
import { zonedWallTimeToUtc } from './dates.js'

export type CalendarEvent = {
  id?: string
  summary: string
  description?: string
  location?: string
  start: Date
  end: Date
  allDay: boolean
  cancelled: boolean
  declined: boolean
  transparent: boolean
}

const HAS_OFFSET = /(Z|[+-]\d{2}:\d{2})$/

function wallDate(date: string, tz: string): Date {
  const m = date.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) throw new Error(`calendar: unrecognized all-day date "${date}"`)
  return zonedWallTimeToUtc(Number(m[1]), Number(m[2]), Number(m[3]), 0, 0, tz)
}

function instant(t: { dateTime?: string; date?: string }, tz: string): { at: Date; allDay: boolean } {
  if (t.dateTime) {
    // The server labels timeZone "UTC" whatever the zone really is, so only an explicit
    // offset is trustworthy. Anything else would be a guess about which zone was meant.
    if (!HAS_OFFSET.test(t.dateTime)) throw new Error(`calendar: dateTime "${t.dateTime}" has no UTC offset`)
    const at = new Date(t.dateTime)
    if (Number.isNaN(at.getTime())) throw new Error(`calendar: unparsable dateTime "${t.dateTime}"`)
    return { at, allDay: false }
  }
  if (t.date) return { at: wallDate(t.date, tz), allDay: true }
  throw new Error('calendar: event time has neither dateTime nor date')
}

function normalize(raw: CalendarEventRaw, tz: string): CalendarEvent {
  const start = instant(raw.start, tz)
  const end = instant(raw.end, tz)
  if (end.at.getTime() <= start.at.getTime()) throw new Error(`calendar: event "${raw.summary ?? raw.id ?? '?'}" has an end that is not after its start`)
  return {
    ...(raw.id ? { id: raw.id } : {}),
    summary: raw.summary?.trim() || '(no title)',
    ...(raw.description ? { description: raw.description } : {}),
    ...(raw.location ? { location: raw.location } : {}),
    start: start.at,
    end: end.at,
    allDay: start.allDay,
    cancelled: raw.status === 'cancelled',
    declined: raw.attendees?.some((a) => a.self && a.responseStatus === 'declined') ?? false,
    transparent: raw.transparency === 'transparent',
  }
}

// Parses the text google-calendar-mcp's list-events returns ({"events": [...]},
// confirmed against a live capture). Throws rather than returning partial or
// guessed data: the agent turns a thrown error into a tool error the model
// can see, which is better than silently computing "free" from a half-read
// calendar.
export function parseCalendarEvents(text: string, tz: string): CalendarEvent[] {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`calendar: could not read list-events output: ${text.slice(0, 200)}`)
  }
  const parsed = ListEventsResponse.safeParse(json)
  if (!parsed.success) throw new Error(`calendar: unexpected list-events output shape: ${parsed.error.message.slice(0, 200)}`)
  const { events, totalCount } = parsed.data
  if (totalCount !== undefined && totalCount !== events.length) {
    throw new Error(`calendar: list-events result was truncated (${events.length} of ${totalCount} events returned)`)
  }
  return events.map((e) => normalize(e, tz))
}
