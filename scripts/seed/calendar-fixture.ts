// The seed events as data, so the generator (calendar.ts), the verifier and the tests
// share one copy.
export type SeedEvent = {
  // Day offset from the reference Monday: 0 = that Monday, 7 = the Monday
  // after, etc.
  dayOffset: number
  startHour: number
  startMinute: number
  endHour: number
  endMinute: number
  summary: string
  description?: string
}

// Some time is left free on purpose, for requests like these:
//   week 1, Thursday from 12:00: "When am I free Thursday afternoon?"
//   week 2, Wednesday afternoon and Thursday midday: "suggest two slots next week"
export const EVENTS: SeedEvent[] = [
  // --- Week 1 ---
  { dayOffset: 0, startHour: 10, startMinute: 0, endHour: 10, endMinute: 30, summary: 'Atlas sync' },
  { dayOffset: 1, startHour: 9, startMinute: 0, endHour: 9, endMinute: 30, summary: 'Standup' },
  { dayOffset: 2, startHour: 14, startMinute: 0, endHour: 14, endMinute: 30, summary: '1:1 with Sarah' },
  {
    dayOffset: 3,
    startHour: 9,
    startMinute: 0,
    endHour: 10,
    endMinute: 0,
    summary: 'Design review: pagination follow-up',
    description: 'Follow-up on the cursor pagination design review.',
  },
  { dayOffset: 3, startHour: 10, startMinute: 30, endHour: 11, endMinute: 30, summary: 'Partner call' },
  { dayOffset: 4, startHour: 11, startMinute: 0, endHour: 12, endMinute: 0, summary: 'v2 spec review', description: 'Full v2 spec walkthrough with Sarah.' },

  // --- Week 2 ---
  { dayOffset: 7, startHour: 10, startMinute: 0, endHour: 10, endMinute: 30, summary: 'Atlas sync' },
  { dayOffset: 7, startHour: 13, startMinute: 0, endHour: 14, endMinute: 0, summary: '1:1 with Dev' },
  { dayOffset: 8, startHour: 9, startMinute: 0, endHour: 12, endMinute: 0, summary: 'Focus: v2 spec write-up' },
  { dayOffset: 9, startHour: 9, startMinute: 0, endHour: 10, endMinute: 0, summary: 'Standup' },
  // Wed afternoon (10:00-17:00) intentionally left clear — gap 1.
  { dayOffset: 10, startHour: 9, startMinute: 0, endHour: 11, endMinute: 0, summary: 'Migration plan working session' },
  // Thu midday (11:00-15:00) intentionally left clear — gap 2.
  { dayOffset: 10, startHour: 15, startMinute: 0, endHour: 16, endMinute: 0, summary: 'Partner sync' },
  { dayOffset: 11, startHour: 10, startMinute: 0, endHour: 11, endMinute: 0, summary: 'Sprint retro' },
]

// The free windows, as day offset and local hours. `pnpm seed:verify` and
// test/seed.test.ts check that no event overlaps them.
export const DESIGNED_GAPS = [
  { name: 'week 1 Thursday afternoon', dayOffset: 3, startHour: 12, endHour: 17 },
  { name: 'week 2 Wednesday afternoon', dayOffset: 9, startHour: 10, endHour: 17 },
  { name: 'week 2 Thursday midday', dayOffset: 10, startHour: 11, endHour: 15 },
] as const
