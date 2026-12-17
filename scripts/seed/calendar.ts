// Writes scripts/seed/atlas-calendar.ics, the fictional events for the test calendar.
//   pnpm seed:calendar [YYYY-MM-DD]
//
// It never contacts Google: import the file yourself (Google Calendar, Settings,
// Import & export). The optional date is the Monday of the first week and defaults to
// this week's Monday in TZ. Events cover that week and the next.
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

import { EVENTS, type SeedEvent } from './calendar-fixture.js'
import { DAY_MS, pad, zonedTodayMonday, zonedWallTimeToUtc } from './time.js'

const TZ = process.env.TZ ?? 'America/Chicago'
const OUT_PATH = path.join(import.meta.dirname, 'atlas-calendar.ics')

function icsStamp(date: Date): string {
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  )
}

function buildIcs(monday: { year: number; month: number; day: number }, events: SeedEvent[], tz: string, now: Date): string {
  const lines: string[] = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//inbox-agent//seed-calendar//EN', 'CALSCALE:GREGORIAN']

  for (const [i, ev] of events.entries()) {
    const dayMs = Date.UTC(monday.year, monday.month - 1, monday.day, 12) + ev.dayOffset * DAY_MS
    const day = new Date(dayMs)
    const y = day.getUTCFullYear()
    const mo = day.getUTCMonth() + 1
    const d = day.getUTCDate()
    const start = zonedWallTimeToUtc(y, mo, d, ev.startHour, ev.startMinute, tz)
    const end = zonedWallTimeToUtc(y, mo, d, ev.endHour, ev.endMinute, tz)

    lines.push(
      'BEGIN:VEVENT',
      `UID:inbox-agent-seed-${i}-${icsStamp(start)}@lantern.example`,
      `DTSTAMP:${icsStamp(now)}`,
      `DTSTART:${icsStamp(start)}`,
      `DTEND:${icsStamp(end)}`,
      `SUMMARY:${ev.summary}`,
      ...(ev.description ? [`DESCRIPTION:${ev.description}`] : []),
      'END:VEVENT',
    )
  }

  lines.push('END:VCALENDAR')
  return lines.join('\r\n') + '\r\n'
}

async function main(): Promise<void> {
  const arg = process.argv[2]
  let monday: { year: number; month: number; day: number }
  if (arg) {
    const m = arg.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (!m) throw new Error(`scripts/seed/calendar: expected YYYY-MM-DD, got "${arg}"`)
    monday = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) }
  } else {
    monday = zonedTodayMonday(TZ, new Date())
  }

  const ics = buildIcs(monday, EVENTS, TZ, new Date())
  await writeFile(OUT_PATH, ics, 'utf8')
  console.log(`scripts/seed/calendar: wrote ${EVENTS.length} events to ${OUT_PATH}`)
  console.log(`  week 1 starts ${monday.year}-${pad(monday.month)}-${pad(monday.day)} (TZ=${TZ})`)
  console.log('  Import it: Google Calendar -> Settings -> Import & export -> Import.')
}

main().catch((e) => {
  console.error('FAILED:', e instanceof Error ? e.message : e)
  process.exit(1)
})
