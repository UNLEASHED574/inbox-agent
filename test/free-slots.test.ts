import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { parseCalendarEvents, type CalendarEvent } from '../src/agents/calendar-events.js'
import { formatLocal, type YMD } from '../src/agents/dates.js'
import { findFreeSlots } from '../src/agents/free-slots.js'

const TZ = 'America/Chicago'
const fixture = readFileSync(path.join(import.meta.dirname, 'fixtures', 'mcp', 'list-events.txt'), 'utf8')
const d = (year: number, month: number, day: number): YMD => ({ year, month, day })

// Thursday 2026-10-15, local clock times (CDT, -05:00).
function ev(startHm: string, endHm: string, extra: Partial<CalendarEvent> = {}, day = '2026-10-15'): CalendarEvent {
  return {
    summary: 'busy',
    start: new Date(`${day}T${startHm}:00-05:00`),
    end: new Date(`${day}T${endHm}:00-05:00`),
    allDay: false,
    cancelled: false,
    declined: false,
    transparent: false,
    ...extra,
  }
}

const show = (slots: { start: Date; end: Date }[]) => slots.map((s) => `${formatLocal(s.start, TZ)}-${formatLocal(s.end, TZ).slice(-5)}`)

const thursday = { rangeStart: d(2026, 10, 15), rangeEnd: d(2026, 10, 15), tz: TZ }

describe('findFreeSlots', () => {
  it('returns the whole working day when nothing is booked', () => {
    expect(show(findFreeSlots({ ...thursday, events: [] }))).toEqual(['Thu 2026-10-15 09:00-17:00'])
  })

  it('subtracts events and keeps maximal gaps', () => {
    const slots = findFreeSlots({ ...thursday, events: [ev('10:00', '11:00'), ev('13:00', '14:30')] })
    expect(show(slots)).toEqual(['Thu 2026-10-15 09:00-10:00', 'Thu 2026-10-15 11:00-13:00', 'Thu 2026-10-15 14:30-17:00'])
    expect(slots.map((s) => s.minutes)).toEqual([60, 120, 150])
  })

  it('merges overlapping and back-to-back events', () => {
    const slots = findFreeSlots({ ...thursday, events: [ev('10:00', '11:00'), ev('10:30', '12:00'), ev('12:00', '13:00')] })
    expect(show(slots)).toEqual(['Thu 2026-10-15 09:00-10:00', 'Thu 2026-10-15 13:00-17:00'])
  })

  it('drops gaps shorter than the requested duration', () => {
    const events = [ev('09:30', '10:00'), ev('10:20', '17:00')]
    expect(show(findFreeSlots({ ...thursday, events, minutes: 30 }))).toEqual(['Thu 2026-10-15 09:00-09:30'])
    expect(show(findFreeSlots({ ...thursday, events, minutes: 15 }))).toEqual(['Thu 2026-10-15 09:00-09:30', 'Thu 2026-10-15 10:00-10:20'])
    expect(findFreeSlots({ ...thursday, events, minutes: 60 })).toEqual([])
  })

  it('applies morning and afternoon windows', () => {
    const events = [ev('11:00', '13:00')]
    expect(show(findFreeSlots({ ...thursday, events, part: 'morning' }))).toEqual(['Thu 2026-10-15 09:00-11:00'])
    expect(show(findFreeSlots({ ...thursday, events, part: 'afternoon' }))).toEqual(['Thu 2026-10-15 13:00-17:00'])
  })

  it('clips events that straddle the window edges', () => {
    const events = [ev('08:00', '09:30'), ev('16:30', '18:00')]
    expect(show(findFreeSlots({ ...thursday, events }))).toEqual(['Thu 2026-10-15 09:30-16:30'])
  })

  it('ignores cancelled, declined and transparent events', () => {
    const events = [ev('10:00', '12:00', { cancelled: true }), ev('12:00', '13:00', { declined: true }), ev('13:00', '14:00', { transparent: true })]
    expect(show(findFreeSlots({ ...thursday, events }))).toEqual(['Thu 2026-10-15 09:00-17:00'])
  })

  it('treats an all-day event as blocking the whole day, unless it is transparent', () => {
    const allDay = (extra: Partial<CalendarEvent> = {}) =>
      ev('00:00', '23:59', { allDay: true, start: new Date('2026-10-15T00:00:00-05:00'), end: new Date('2026-10-16T00:00:00-05:00'), ...extra })
    expect(findFreeSlots({ ...thursday, events: [allDay()] })).toEqual([])
    expect(show(findFreeSlots({ ...thursday, events: [allDay({ transparent: true })] }))).toEqual(['Thu 2026-10-15 09:00-17:00'])
  })

  it('skips weekends by default and honours custom working days', () => {
    const weekend = { rangeStart: d(2026, 10, 17), rangeEnd: d(2026, 10, 18), tz: TZ, events: [] }
    expect(findFreeSlots(weekend)).toEqual([])
    expect(findFreeSlots({ ...weekend, hours: { startHour: 9, endHour: 17, days: [0, 6] } })).toHaveLength(2)
  })

  it('never offers time that has already passed', () => {
    const now = new Date('2026-10-15T13:20:00-05:00')
    expect(show(findFreeSlots({ ...thursday, events: [], now }))).toEqual(['Thu 2026-10-15 13:20-17:00'])
    expect(findFreeSlots({ ...thursday, events: [], now: new Date('2026-10-15T18:00:00-05:00') })).toEqual([])
  })

  it('spans several days in order', () => {
    const slots = findFreeSlots({ rangeStart: d(2026, 10, 15), rangeEnd: d(2026, 10, 19), tz: TZ, events: [ev('09:00', '17:00')], part: 'afternoon' })
    expect(show(slots)).toEqual(['Fri 2026-10-16 12:00-17:00', 'Mon 2026-10-19 12:00-17:00'])
  })

  it('keeps 09:00-17:00 local across the fall-back transition (Sun 2026-11-01)', () => {
    const slots = findFreeSlots({ rangeStart: d(2026, 11, 2), rangeEnd: d(2026, 11, 2), tz: TZ, events: [] })
    expect(show(slots)).toEqual(['Mon 2026-11-02 09:00-17:00'])
    expect(slots[0].minutes).toBe(480)
  })

  it('refuses an absurdly long range', () => {
    expect(() => findFreeSlots({ rangeStart: d(2026, 1, 1), rangeEnd: d(2026, 12, 31), tz: TZ, events: [] })).toThrow(/range/)
  })
})

describe('against the seeded calendar fixture (week of 2026-10-12)', () => {
  const events = parseCalendarEvents(fixture, TZ)

  it('golden command 3: Thursday afternoon of week 1 is wide open', () => {
    expect(show(findFreeSlots({ ...thursday, events, part: 'afternoon' }))).toEqual(['Thu 2026-10-15 12:00-17:00'])
  })

  it('week 1 Thursday, full working day, around the two morning meetings', () => {
    expect(show(findFreeSlots({ ...thursday, events }))).toEqual(['Thu 2026-10-15 10:00-10:30', 'Thu 2026-10-15 11:30-17:00'])
  })

  it('golden command 4: next week has a clear Wednesday afternoon and Thursday midday', () => {
    const next = { rangeStart: d(2026, 10, 19), rangeEnd: d(2026, 10, 23), tz: TZ, events }
    expect(show(findFreeSlots({ ...next, part: 'afternoon', minutes: 60 }))).toContain('Wed 2026-10-21 12:00-17:00')
    expect(show(findFreeSlots({ ...next, minutes: 120 }))).toContain('Thu 2026-10-22 11:00-15:00')
  })
})
