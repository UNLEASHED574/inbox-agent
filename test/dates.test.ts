import { describe, expect, it } from 'vitest'

import {
  DEFAULT_WORKING_HOURS,
  formatLocal,
  localTimeToUtc,
  naiveLocalIso,
  offsetIso,
  zonedWallTimeToUtc,
  partWindow,
  resolveRange,
  type YMD,
} from '../src/agents/dates.js'

const TZ = 'America/Chicago'
// Tuesday 2026-10-13.
const TODAY: YMD = { year: 2026, month: 10, day: 13 }
const d = (year: number, month: number, day: number): YMD => ({ year, month, day })

describe('resolveRange', () => {
  it.each([
    ['today', d(2026, 10, 13)],
    ['Tomorrow', d(2026, 10, 14)],
    ['thursday', d(2026, 10, 15)],
    ['  THURSDAY ', d(2026, 10, 15)],
    ['thu', d(2026, 10, 15)],
    ['this thursday', d(2026, 10, 15)],
    ['tuesday', d(2026, 10, 13)], // today is that weekday: today
    ['monday', d(2026, 10, 19)], // already past this week: the next one
    ['sunday', d(2026, 10, 18)],
    ['next thursday', d(2026, 10, 22)],
    ['next monday', d(2026, 10, 19)],
    ['next sunday', d(2026, 10, 25)],
    ['2026-12-25', d(2026, 12, 25)],
  ])('%s -> single day', (ref, expected) => {
    expect(resolveRange(ref, TODAY)).toEqual({ start: expected, end: expected })
  })

  it('this week and next week are Monday through Sunday', () => {
    expect(resolveRange('this week', TODAY)).toEqual({ start: d(2026, 10, 12), end: d(2026, 10, 18) })
    expect(resolveRange('next week', TODAY)).toEqual({ start: d(2026, 10, 19), end: d(2026, 10, 25) })
  })

  it('on a Sunday, "this week" is the week that is ending and "next week" starts tomorrow', () => {
    const sunday = d(2026, 10, 18)
    expect(resolveRange('this week', sunday)).toEqual({ start: d(2026, 10, 12), end: d(2026, 10, 18) })
    expect(resolveRange('next week', sunday)).toEqual({ start: d(2026, 10, 19), end: d(2026, 10, 25) })
  })

  it('crosses month and year boundaries', () => {
    expect(resolveRange('next thursday', d(2026, 12, 30))).toEqual({ start: d(2027, 1, 7), end: d(2027, 1, 7) })
    expect(resolveRange('tomorrow', d(2026, 12, 31)).start).toEqual(d(2027, 1, 1))
  })

  it.each(['', 'soonish', 'thursday afternoon', 'last friday', '2026-02-30', '2026-13-01', 'next next week'])('rejects %j with the accepted forms listed', (ref) => {
    expect(() => resolveRange(ref, TODAY)).toThrow(/could not understand|not a real calendar date/)
  })
})

describe('partWindow', () => {
  it('splits the default working day at noon', () => {
    expect(partWindow('morning')).toEqual({ startHour: 9, endHour: 12 })
    expect(partWindow('afternoon')).toEqual({ startHour: 12, endHour: 17 })
    expect(partWindow('any')).toEqual({ startHour: 9, endHour: 17 })
  })

  it('clips to custom working hours', () => {
    const hours = { startHour: 13, endHour: 20, days: [1, 2, 3, 4, 5] }
    expect(partWindow('morning', hours)).toEqual({ startHour: 13, endHour: 12 }) // empty: start after end
    expect(partWindow('afternoon', hours)).toEqual({ startHour: 13, endHour: 20 })
  })

  it('default working days are Monday to Friday', () => {
    expect([...DEFAULT_WORKING_HOURS.days]).toEqual([1, 2, 3, 4, 5])
  })
})

describe('formatting', () => {
  it('renders local wall-clock time, not UTC', () => {
    const instant = new Date('2026-10-15T17:00:00Z') // 12:00 CDT
    expect(formatLocal(instant, TZ)).toBe('Thu 2026-10-15 12:00')
    expect(naiveLocalIso(instant, TZ)).toBe('2026-10-15T12:00:00')
  })

  it('follows the offset across the fall-back transition', () => {
    expect(formatLocal(new Date('2026-11-02T15:00:00Z'), TZ)).toBe('Mon 2026-11-02 09:00') // CST, -06:00
  })
})

describe('offsetIso', () => {
  it('renders local wall-clock time with the zone offset in force at that instant', () => {
    expect(offsetIso(new Date('2026-10-15T17:00:00Z'), TZ)).toBe('2026-10-15T12:00:00-05:00')
    expect(offsetIso(new Date('2026-11-02T15:00:00Z'), TZ)).toBe('2026-11-02T09:00:00-06:00')
    expect(offsetIso(new Date('2026-10-15T17:00:00Z'), 'UTC')).toBe('2026-10-15T17:00:00+00:00')
  })

  it('round-trips through Date', () => {
    const at = new Date('2026-03-15T20:45:00Z')
    expect(new Date(offsetIso(at, TZ)).getTime()).toBe(at.getTime())
  })
})

describe('localTimeToUtc', () => {
  it('converts a normal local time', () => {
    expect(localTimeToUtc(d(2026, 10, 15), 14, 0, TZ).toISOString()).toBe('2026-10-15T19:00:00.000Z')
  })

  it('rejects a local time that does not exist (spring-forward gap, 2026-03-08 02:30 Chicago)', () => {
    expect(() => localTimeToUtc(d(2026, 3, 8), 2, 30, TZ)).toThrow(/does not exist/)
    expect(localTimeToUtc(d(2026, 3, 8), 3, 30, TZ).toISOString()).toBe('2026-03-08T08:30:00.000Z')
  })

  it.each([[24, 0], [9, 60], [-1, 0]])('rejects out-of-range %i:%i', (h, m) => {
    expect(() => localTimeToUtc(d(2026, 10, 15), h, m, TZ)).toThrow(/invalid time/)
  })
})

describe('zonedWallTimeToUtc on DST-transition days', () => {
  it.each([
    ['spring forward, before the change', [2026, 3, 8, 1, 30], '2026-03-08T07:30:00.000Z'], // CST
    ['spring forward, just after the change', [2026, 3, 8, 3, 30], '2026-03-08T08:30:00.000Z'], // CDT
    ['spring forward, later that day', [2026, 3, 8, 9, 0], '2026-03-08T14:00:00.000Z'],
    ['fall back, first 01:30 (still CDT)', [2026, 11, 1, 1, 30], '2026-11-01T06:30:00.000Z'],
    ['fall back, later that day (CST)', [2026, 11, 1, 9, 0], '2026-11-01T15:00:00.000Z'],
    ['an ordinary day', [2026, 10, 15, 14, 0], '2026-10-15T19:00:00.000Z'],
  ] as const)('%s', (_name, [y, mo, da, h, mi], expected) => {
    expect(zonedWallTimeToUtc(y, mo, da, h, mi, TZ).toISOString()).toBe(expected)
  })

  it('also handles a zone east of UTC', () => {
    expect(zonedWallTimeToUtc(2026, 3, 29, 9, 0, 'Europe/Berlin').toISOString()).toBe('2026-03-29T07:00:00.000Z') // CEST after the change
    expect(zonedWallTimeToUtc(2026, 10, 25, 9, 0, 'Europe/Berlin').toISOString()).toBe('2026-10-25T08:00:00.000Z') // CET after the change
  })
})
