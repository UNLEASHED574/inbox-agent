import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { parseCalendarEvents } from '../src/agents/calendar-events.js'

const TZ = 'America/Chicago'
const fixture = readFileSync(path.join(import.meta.dirname, 'fixtures', 'mcp', 'list-events.txt'), 'utf8')

const wrap = (events: unknown[]) => JSON.stringify({ events })

describe('parseCalendarEvents', () => {
  it('parses the real captured list-events output', () => {
    const events = parseCalendarEvents(fixture, TZ)
    expect(events).toHaveLength(13)
    const first = events[0]
    expect(first.summary).toBe('Atlas sync')
    expect(first.start.toISOString()).toBe('2026-10-12T15:00:00.000Z') // 10:00-05:00; the "UTC" label is ignored
    expect(first.end.toISOString()).toBe('2026-10-12T15:30:00.000Z')
    expect(first.allDay).toBe(false)
  })

  it('returns an empty list for an empty calendar', () => {
    expect(parseCalendarEvents(wrap([]), TZ)).toEqual([])
  })

  it('throws when the server reports more events than it returned (truncated result)', () => {
    const event = { summary: 'x', start: { dateTime: '2026-10-15T10:00:00-05:00' }, end: { dateTime: '2026-10-15T11:00:00-05:00' } }
    expect(() => parseCalendarEvents(JSON.stringify({ events: [event], totalCount: 250 }), TZ)).toThrow(/truncated|1 of 250/)
    expect(parseCalendarEvents(JSON.stringify({ events: [event], totalCount: 1 }), TZ)).toHaveLength(1)
  })

  it('treats an all-day event as local midnight to local midnight (end exclusive)', () => {
    const [e] = parseCalendarEvents(wrap([{ summary: 'Offsite', start: { date: '2026-10-15' }, end: { date: '2026-10-16' } }]), TZ)
    expect(e.allDay).toBe(true)
    expect(e.start.toISOString()).toBe('2026-10-15T05:00:00.000Z')
    expect(e.end.toISOString()).toBe('2026-10-16T05:00:00.000Z')
  })

  it('flags cancelled, declined, and transparent ("free") events', () => {
    const t = { dateTime: '2026-10-15T10:00:00-05:00' }
    const u = { dateTime: '2026-10-15T11:00:00-05:00' }
    const [cancelled, declined, transparent, plain] = parseCalendarEvents(
      wrap([
        { summary: 'a', start: t, end: u, status: 'cancelled' },
        { summary: 'b', start: t, end: u, attendees: [{ self: false, responseStatus: 'accepted' }, { self: true, responseStatus: 'declined' }] },
        { summary: 'c', start: t, end: u, transparency: 'transparent' },
        { summary: 'd', start: t, end: u },
      ]),
      TZ,
    )
    expect([cancelled.cancelled, declined.declined, transparent.transparent]).toEqual([true, true, true])
    expect([plain.cancelled, plain.declined, plain.transparent]).toEqual([false, false, false])
  })

  it('gives an untitled event a placeholder instead of dropping it', () => {
    const [e] = parseCalendarEvents(wrap([{ start: { dateTime: '2026-10-15T10:00:00-05:00' }, end: { dateTime: '2026-10-15T11:00:00-05:00' } }]), TZ)
    expect(e.summary).toBe('(no title)')
  })

  it('rejects a dateTime with no UTC offset instead of guessing a zone', () => {
    expect(() => parseCalendarEvents(wrap([{ summary: 'x', start: { dateTime: '2026-10-15T10:00:00' }, end: { dateTime: '2026-10-15T11:00:00' } }]), TZ)).toThrow(/offset/)
  })

  it('rejects an event whose end is not after its start', () => {
    const t = { dateTime: '2026-10-15T10:00:00-05:00' }
    expect(() => parseCalendarEvents(wrap([{ summary: 'x', start: t, end: t }]), TZ)).toThrow(/end/)
  })

  it.each(['', 'MCP error -32600: Google API error', 'null', '{"events": "nope"}', '{"events":[{"summary":"x"}]}'])('throws a clear error for unusable output %j', (text) => {
    expect(() => parseCalendarEvents(text, TZ)).toThrow(/list-events/)
  })
})
