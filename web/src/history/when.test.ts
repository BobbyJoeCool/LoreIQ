// Unit tests for lastActive: how History words when a chat was last active.
import { describe, expect, it } from 'vitest'
import { dayLabel, lastActive, liveDayTitle } from './when'

// Local times, so the tests hold in any time zone.
const now = new Date(2026, 11, 6, 15, 0)
const at = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString()

describe('lastActive', () => {
  it('shows the time for today', () => {
    expect(lastActive(at(2026, 11, 6, 9, 5), now)).toBe('Today 9:05 AM')
  })

  it('counts just after midnight as today', () => {
    expect(lastActive(at(2026, 11, 6, 0, 0), now)).toBe('Today 12:00 AM')
  })

  it('shows the time for yesterday', () => {
    expect(lastActive(at(2026, 11, 5, 23, 59), now)).toBe('Yesterday 11:59 PM')
  })

  it('finds yesterday across a month boundary', () => {
    const first = new Date(2026, 11, 1, 8, 0)
    expect(lastActive(at(2026, 10, 30, 21, 10), first)).toBe('Yesterday 9:10 PM')
  })

  it('shows only the day for earlier this year', () => {
    expect(lastActive(at(2026, 11, 3, 12, 0), now)).toBe('Dec 3')
  })

  it('adds the year for another year', () => {
    expect(lastActive(at(2025, 11, 31, 12, 0), now)).toBe('Dec 31, 2025')
  })

  it('shows an unreadable stamp as it came', () => {
    expect(lastActive('not a date', now)).toBe('not a date')
  })
})

describe('Live day titles', () => {
  it("use the model's title when there is one", () => {
    expect(liveDayTitle({ title: 'The drowned bell', started_at: at(2026, 11, 5, 19, 0) }, now)).toBe(
      'The drowned bell',
    )
  })

  it('are "Live — <day it started>" until then', () => {
    expect(liveDayTitle({ title: null, started_at: at(2026, 11, 5, 19, 0) }, now)).toBe('Live — Dec 5')
  })

  it('add the year for another year', () => {
    expect(dayLabel(at(2025, 0, 2, 19, 0), now)).toBe('Jan 2, 2025')
  })
})
