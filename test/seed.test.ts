import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { DESIGNED_GAPS, EVENTS } from '../scripts/seed/calendar-fixture.js'
import { addDays, rebaseEmailDates, zonedToday, zonedTodayMonday, zonedWallClock, zonedWallTimeToUtc } from '../scripts/seed/time.js'
import { checkCalendar, checkEmails, parseEmailList, parseEventList, type ParsedEvent } from '../scripts/seed/verify-lib.js'

const TZ = 'America/Chicago'
const emails = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'seed', 'emails.json'), 'utf8')) as {
  subject: string
  date: string
  unread?: boolean
}[]

// Tuesday 2026-10-13, mid-morning Central.
const NOW = new Date('2026-10-13T15:00:00Z')

describe('rebaseEmailDates', () => {
  const rebased = rebaseEmailDates(emails, NOW, TZ)

  it('lands the newest message on yesterday in TZ', () => {
    const newest = Math.max(...rebased.map((e) => new Date(e.date).getTime()))
    expect(zonedToday(TZ, new Date(newest))).toEqual({ year: 2026, month: 10, day: 12 })
  })

  it('preserves relative spacing and local wall-clock times', () => {
    for (const [i, e] of rebased.entries()) {
      const before = zonedWallClock(new Date(emails[i].date), TZ)
      const after = zonedWallClock(new Date(e.date), TZ)
      expect([after.hour, after.minute]).toEqual([before.hour, before.minute])
    }
    const gap = (list: { date: string }[], a: number, b: number) => Math.round((new Date(list[a].date).getTime() - new Date(list[b].date).getTime()) / 86_400_000)
    expect(gap(rebased, 0, 5)).toBe(gap(emails, 0, 5))
  })

  it('puts every unread message inside the last 7 days', () => {
    const unread = rebased.filter((e) => e.unread)
    expect(unread).toHaveLength(8)
    for (const e of unread) expect(NOW.getTime() - new Date(e.date).getTime()).toBeLessThan(7 * 86_400_000)
  })

  it('keeps wall-clock time across a DST change (seeding after Nov 1)', () => {
    const after = rebaseEmailDates(emails, new Date('2026-11-10T15:00:00Z'), TZ)
    for (const [i, e] of after.entries()) {
      const before = zonedWallClock(new Date(emails[i].date), TZ)
      const now = zonedWallClock(new Date(e.date), TZ)
      expect([now.hour, now.minute]).toEqual([before.hour, before.minute])
    }
  })

  it('does not mutate its input', () => {
    const copy = JSON.stringify(emails)
    rebaseEmailDates(emails, NOW, TZ)
    expect(JSON.stringify(emails)).toBe(copy)
  })
})

describe('calendar fixture', () => {
  const monday = zonedTodayMonday(TZ, NOW)

  it('week 1 starts on the Monday of the current week', () => {
    expect(monday).toEqual({ year: 2026, month: 10, day: 12 })
  })

  it('designed gaps do not overlap any fixture event', () => {
    for (const gap of DESIGNED_GAPS) {
      const overlapping = EVENTS.filter(
        (e) => e.dayOffset === gap.dayOffset && e.startHour * 60 + e.startMinute < gap.endHour * 60 && e.endHour * 60 + e.endMinute > gap.startHour * 60,
      )
      expect(overlapping, gap.name).toEqual([])
    }
  })

  function asParsed(): ParsedEvent[] {
    return EVENTS.map((ev) => {
      const d = addDays(monday, ev.dayOffset)
      return {
        summary: ev.summary,
        start: zonedWallTimeToUtc(d.year, d.month, d.day, ev.startHour, ev.startMinute, TZ),
        end: zonedWallTimeToUtc(d.year, d.month, d.day, ev.endHour, ev.endMinute, TZ),
      }
    })
  }

  it('the verifier accepts exactly the fixture', () => {
    expect(checkCalendar(asParsed(), monday, TZ).filter((f) => !f.ok)).toEqual([])
  })

  it('flags a duplicate, a stale copy, and an intruder in a designed gap', () => {
    const events = asParsed()
    const stale = { ...events[0], start: new Date(events[0].start.getTime() - 21 * 86_400_000), end: new Date(events[0].end.getTime() - 21 * 86_400_000) }
    const gapDay = addDays(monday, 3)
    const intruder = {
      summary: 'Dentist',
      start: zonedWallTimeToUtc(gapDay.year, gapDay.month, gapDay.day, 14, 0, TZ),
      end: zonedWallTimeToUtc(gapDay.year, gapDay.month, gapDay.day, 15, 0, TZ),
    }
    const failed = checkCalendar([...events, events[1], stale, intruder], monday, TZ).filter((f) => !f.ok).map((f) => f.message)
    expect(failed.some((m) => m.startsWith('duplicate events'))).toBe(true)
    expect(failed.some((m) => m.startsWith('stale fixture events'))).toBe(true)
    expect(failed.some((m) => m.startsWith('non-fixture events'))).toBe(true)
    expect(failed.some((m) => m.startsWith('week 1 Thursday afternoon is not clear'))).toBe(true)
  })
})

describe('parsers and email checks', () => {
  it('parses a block-per-message search_emails listing', () => {
    const text = 'ID: abc\nSubject: Hello\nFrom: a@b.example\nDate: Mon, 12 Oct 2026 14:00:00 +0000\n\nID: def\nSubject: Re: Hello\nFrom: a@b.example\nDate: Mon, 12 Oct 2026 15:00:00 +0000\n'
    expect(parseEmailList(text).map((e) => e.id)).toEqual(['abc', 'def'])
  })

  it('parses JSON list-events output and uses the offset, not a label', () => {
    const text = JSON.stringify({ events: [{ summary: 'Standup', start: { dateTime: '2026-10-13T09:00:00-05:00', timeZone: 'UTC' }, end: { dateTime: '2026-10-13T09:30:00-05:00' } }] })
    const [e] = parseEventList(text)!
    expect(e.start.toISOString()).toBe('2026-10-13T14:00:00.000Z')
  })

  it('returns null for unrecognizable list-events text instead of guessing', () => {
    expect(parseEventList('nothing here')).toBeNull()
  })

  it('flags duplicates and stale unread mail', () => {
    const now = NOW
    const d = (iso: string) => new Date(iso)
    const mail = [
      { id: '1', subject: 'A', date: d('2026-10-12T20:00:00Z') },
      { id: '2', subject: 'A', date: d('2026-10-12T20:00:00Z') },
    ]
    const stale = [{ id: '3', subject: 'Old', date: d('2026-09-01T20:00:00Z') }]
    const failed = checkEmails(mail, stale, now, TZ, { expectedAll: 2, expectedUnread: 1 }).filter((f) => !f.ok)
    expect(failed.map((f) => f.message.split(':')[0])).toEqual(expect.arrayContaining(['duplicate emails (subject|date)', 'unread older than 7 days']))
  })
})
