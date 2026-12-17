// Checks that the test account holds exactly the current seed data:
//   pnpm seed:verify [--capture]
// Read-only: it goes through connectWorkspace(), so only allowlisted search and list
// tools are reachable. Exits non-zero if a check fails.
//
// --capture also saves the raw tool output to test/fixtures/mcp/ for the parser tests,
// with the test account's address redacted.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { connectWorkspace } from '../../src/mcp/workspace.js'
import { addDays, zonedTodayMonday } from './time.js'
import { FIXTURE_QUERY, checkCalendar, checkEmails, parseEmailList, parseEventList, type Finding } from './verify-lib.js'

const TZ = process.env.TZ ?? 'America/Chicago'
const CAPTURE_DIR = path.join(import.meta.dirname, '..', '..', 'test', 'fixtures', 'mcp')

function naive(ymd: { year: number; month: number; day: number }, end = false): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${ymd.year}-${p(ymd.month)}-${p(ymd.day)}T${end ? '23:59:59' : '00:00:00'}`
}

function report(title: string, findings: Finding[]): boolean {
  console.log(`\n${title}`)
  for (const f of findings) console.log(`  ${f.ok ? 'PASS' : 'FAIL'}  ${f.message}`)
  return findings.every((f) => f.ok)
}

async function main(): Promise<void> {
  const capture = process.argv.includes('--capture')
  const now = new Date()
  const monday = zonedTodayMonday(TZ, now)
  const self = process.env.SEED_SELF_EMAIL
  // htmlLink's eid= is base64 of "<event id> <calendar address>", so a plain
  // string replace of the address misses it.
  const redact = (t: string) => {
    const scrubbed = t.replace(/eid=[A-Za-z0-9_-]+/g, 'eid=REDACTED')
    return self ? scrubbed.split(self).join('$SELF') : scrubbed
  }
  const saved: Record<string, string> = {}

  const ws = await connectWorkspace()
  let ok = true
  try {
    const all = await ws.callTool('search_emails', { query: FIXTURE_QUERY, maxResults: 100 })
    const unread = await ws.callTool('search_emails', { query: `${FIXTURE_QUERY} is:unread`, maxResults: 100 })
    const events = await ws.callTool('list-events', {
      calendarId: 'primary',
      timeMin: naive(addDays(monday, -60)),
      timeMax: naive(addDays(monday, 28), true),
      timeZone: TZ,
    })
    if (!all.isError) saved['search_emails.txt'] = all.text
    if (!unread.isError) saved['search_emails-unread.txt'] = unread.text
    if (!events.isError) saved['list-events.txt'] = events.text

    for (const [name, r] of [['search_emails', all], ['search_emails (unread)', unread], ['list-events', events]] as const) {
      if (r.isError) {
        console.log(`\nFAIL  ${name} returned an error: ${r.text.slice(0, 300)}`)
        ok = false
      }
    }

    if (ok) {
      ok = report(`Gmail (${FIXTURE_QUERY})`, checkEmails(parseEmailList(all.text), parseEmailList(unread.text), now, TZ)) && ok
      const parsed = parseEventList(events.text)
      if (parsed === null) {
        console.log(`\nFAIL  Calendar: could not parse list-events output. First 600 chars:\n${events.text.slice(0, 600)}`)
        ok = false
      } else {
        ok = report(`Calendar (week of ${naive(monday).slice(0, 10)}, TZ=${TZ})`, checkCalendar(parsed, monday, TZ)) && ok
      }
    }
  } finally {
    await ws.close()
  }

  if (capture) {
    await mkdir(CAPTURE_DIR, { recursive: true })
    for (const [name, text] of Object.entries(saved)) await writeFile(path.join(CAPTURE_DIR, name), redact(text), 'utf8')
    console.log(`\ncaptured ${Object.keys(saved).length} raw outputs to ${CAPTURE_DIR}`)
  }

  console.log(ok ? '\nseed:verify OK' : '\nseed:verify FAILED')
  process.exit(ok ? 0 : 1)
}

main().catch((e) => {
  console.error('\nFAILED:', e instanceof Error ? e.message : e)
  process.exit(1)
})
