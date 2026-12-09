// Unit tests for how the Settings screen words sizes, memory and keep-alives.
import { describe, expect, it } from 'vitest'
import { gigabytes, keepAliveLabel, memoryGigabytes, memoryText, modelLabel } from './format'

const GB = 1_000_000_000
const GiB = 2 ** 30

describe('the Settings screen’s wording', () => {
  it('writes sizes the way Ollama lists them', () => {
    expect(gigabytes(3.34 * GB)).toBe('3.3 GB')
    expect(gigabytes(0.6 * GB)).toBe('0.6 GB')
    expect(gigabytes(12.4 * GB)).toBe('12 GB')
  })

  it('writes memory the way the computer reports it', () => {
    expect(memoryGigabytes(24 * GiB)).toBe('24 GB')
    expect(memoryGigabytes(18 * GiB)).toBe('18 GB')
    expect(memoryGigabytes(8164039732)).toBe('7.6 GB')
  })

  it('names each keep-alive in words', () => {
    expect(keepAliveLabel('5m')).toBe('5 minutes')
    expect(keepAliveLabel('1h')).toBe('1 hour')
    expect(keepAliveLabel('2h')).toBe('2 hours')
  })

  it('labels a model with its size, parameters and whether the pack recommends it here', () => {
    const model = { name: 'phi4-mini:latest', size: 2.5 * GB, parameter_size: '3.8B', recommended: ['live' as const] }
    expect(modelLabel(model, 'live')).toBe('phi4-mini:latest (2.5 GB, 3.8B), recommended')
    expect(modelLabel(model, 'prep')).toBe('phi4-mini:latest (2.5 GB, 3.8B)')
    expect(modelLabel({ ...model, parameter_size: '' }, 'prep')).toBe('phi4-mini:latest (2.5 GB)')
  })

  it('says how much memory the two models need, and warns when it’s too much', () => {
    expect(memoryText({ needed: 12 * GiB, limit: 18 * GiB, total: 24 * GiB, fits: true })).toBe(
      "Both models together need about 12 GB, within the 18 GB LoreIQ plans to use (three quarters of this computer's 24 GB).",
    )
    expect(memoryText({ needed: 13 * GiB, limit: 12 * GiB, total: 16 * GiB, fits: false })).toMatch(
      /^These two models may not fit in memory together: they need about 13 GB, more than the 12 GB/,
    )
  })
})
