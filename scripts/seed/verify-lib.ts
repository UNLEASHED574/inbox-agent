// Pure checks behind `pnpm seed:verify`. No I/O, so test/seed.test.ts can run
// them against fabricated tool output. The MCP output formats are third-party
// text; the parsers report "could not parse" rather than guessing, and
// `--capture` saves the raw output for the parser tests.
import { parseCalendarEvents } from '../../src/agents/calendar-events.js'
import { DESIGNED_GAPS, EVENTS } from './calendar-fixture.js'
import { addDays, zonedWallClock, zonedWallTimeToUtc, type YMD } from './time.js'

export const EXPECTED_EMAILS = 30
export const EXPECTED_UNREAD = 8
export const EXPECTED_EVENTS = EVENTS.length

export const FIXTURE_DOMAINS = [
  'lantern.example',
  'cloudhost.example',
  'calendarapp.example',
  'devtools.example',
  'github.example',
  'saasreviews.example',
  'statuspage.example',
  'teamchat.example',
  'techweekly.example',
]
export const FIXTURE_QUERY = `from:(${FIXTURE_DOMAINS.join(' OR ')})`

export type ParsedEmail = { id: string; subject: string; date: Date }

export type ParsedEvent = { summary: string; start: Date; end: Date }

export function parseEmailList(text: string): ParsedEmail[] {
  const out: ParsedEmail[] = []
  for (const block of text.split(/\n\s*\n/)) {
    const id = block.match(/^\s*ID:\s*(\S+)/im)?.[1]
    const subject = block.match(/^\s*Subject:\s*(.*)$/im)?.[1]?.trim() ?? ''
    const dateRaw = block.match(/^\s*Date:\s*(.*)$/im)?.[1]?.trim()
    if (!id || !dateRaw) continue
    const date = new Date(dateRaw)
    if (Number.isNaN(date.getTime())) continue
    out.push({ id, subject, date })
  }
  return out
}

// list-events output is JSON ({"events": [...]}, confirmed against a live
// capture); the production parser owns the format. null means unparsable.
export function parseEventList(text: string): ParsedEvent[] | null {
  try {
    return parseCalendarEvents(text, 'UTC').map((e) => ({ summary: e.summary, start: e.start, end: e.end }))
  } catch {
    return null
  }
}

export type Finding = { ok: boolean; message: string }

export function checkEmails(
  all: ParsedEmail[],
  unread: ParsedEmail[],
  now: Date,
  tz: string,
  fixtures: { expectedAll?: number; expectedUnread?: number } = {},
): Finding[] {
  const expectedAll = fixtures.expectedAll ?? EXPECTED_EMAILS
  const expectedUnread = fixtures.expectedUnread ?? EXPECTED_UNREAD
  const findings: Finding[] = []
  const add = (ok: boolean, message: string) => findings.push({ ok, message })

  add(all.length === expectedAll, `fixture emails: found ${all.length}, expected ${expectedAll}`)
  add(unread.length === expectedUnread, `unread fixture emails: found ${unread.length}, expected ${expectedUnread}`)

  const seen = new Map<string, number>()
  for (const e of all) {
    const key = `${e.subject}|${e.date.toISOString()}`
    seen.set(key, (seen.get(key) ?? 0) + 1)
  }
  const dupes = [...seen.entries()].filter(([, n]) => n > 1)
  add(dupes.length === 0, dupes.length ? `duplicate emails (subject|date): ${dupes.map(([k]) => k).join('; ')}` : 'no duplicate emails')

  const cutoff = now.getTime() - 7 * 86_400_000
  const stale = unread.filter((e) => e.date.getTime() < cutoff)
  add(stale.length === 0, stale.length ? `unread older than 7 days: ${stale.map((e) => e.subject).join('; ')}` : 'all unread within the last 7 days')

  if (all.length) {
    const newest = Math.max(...all.map((e) => e.date.getTime()))
    const ageDays = (now.getTime() - newest) / 86_400_000
    add(ageDays <= 2, `newest email is ${ageDays.toFixed(1)} days old (must be <= 2) in TZ ${tz}`)
  }
  return findings
}

function eventKey(e: ParsedEvent): string {
  return `${e.summary}|${e.start.toISOString()}`
}

// `monday` is the reference Monday the fixture was generated for.
export function checkCalendar(events: ParsedEvent[], monday: YMD, tz: string): Finding[] {
  const findings: Finding[] = []
  const add = (ok: boolean, message: string) => findings.push({ ok, message })

  const windowStart = zonedWallTimeToUtc(monday.year, monday.month, monday.day, 0, 0, tz)
  const end = addDays(monday, 14)
  const windowEnd = zonedWallTimeToUtc(end.year, end.month, end.day, 0, 0, tz)
  const inWindow = (e: ParsedEvent) => e.start >= windowStart && e.start < windowEnd

  const fixtureSummaries = new Set(EVENTS.map((e) => e.summary))
  const fixtureEvents = events.filter((e) => fixtureSummaries.has(e.summary))
  const inside = fixtureEvents.filter(inWindow)
  const outside = fixtureEvents.filter((e) => !inWindow(e))

  add(inside.length === EXPECTED_EVENTS, `fixture events inside the window: found ${inside.length}, expected ${EXPECTED_EVENTS}`)
  add(outside.length === 0, outside.length ? `stale fixture events outside the window: ${outside.map(eventKey).join('; ')}` : 'no stale fixture events')

  const counts = new Map<string, number>()
  for (const e of fixtureEvents) counts.set(eventKey(e), (counts.get(eventKey(e)) ?? 0) + 1)
  const dupes = [...counts.entries()].filter(([, n]) => n > 1)
  add(dupes.length === 0, dupes.length ? `duplicate events: ${dupes.map(([k]) => k).join('; ')}` : 'no duplicate events')

  const intruders = events.filter((e) => inWindow(e) && !fixtureSummaries.has(e.summary))
  add(intruders.length === 0, intruders.length ? `non-fixture events inside the window (distort free slots): ${intruders.map(eventKey).join('; ')}` : 'no non-fixture events inside the window')

  const designed = new Set(
    EVENTS.map((ev) => {
      const day = addDays(monday, ev.dayOffset)
      return `${ev.summary}|${zonedWallTimeToUtc(day.year, day.month, day.day, ev.startHour, ev.startMinute, tz).toISOString()}`
    }),
  )
  const misplaced = inside.filter((e) => !designed.has(eventKey(e)))
  add(misplaced.length === 0, misplaced.length ? `fixture events at the wrong time: ${misplaced.map((e) => `${e.summary} @ ${fmt(e.start, tz)}`).join('; ')}` : 'every fixture event is at its designed local time')

  for (const gap of DESIGNED_GAPS) {
    const day = addDays(monday, gap.dayOffset)
    const gs = zonedWallTimeToUtc(day.year, day.month, day.day, gap.startHour, 0, tz)
    const ge = zonedWallTimeToUtc(day.year, day.month, day.day, gap.endHour, 0, tz)
    const overlapping = events.filter((e) => e.start < ge && e.end > gs)
    add(overlapping.length === 0, overlapping.length ? `${gap.name} is not clear: ${overlapping.map(eventKey).join('; ')}` : `${gap.name} is clear`)
  }
  return findings
}

function fmt(d: Date, tz: string): string {
  const w = zonedWallClock(d, tz)
  return `${w.year}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')} ${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')}`
}
