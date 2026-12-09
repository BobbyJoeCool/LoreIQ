// Unit tests for problemBanner: what a failed request says, and Retry.
import { describe, expect, it } from 'vitest'
import { ApiError, ApiUnreachableError } from '../api/client'
import { problemBanner } from './problem'

describe('problemBanner', () => {
  it("uses Phase 1's wording when the server can't be reached", () => {
    expect(problemBanner(new ApiUnreachableError())).toEqual({
      kind: 'api-unreachable',
      text: "Can't reach the LoreIQ server. Make sure it's running, then press Retry.",
    })
  })

  it('names any other error and offers Retry', () => {
    expect(problemBanner(new ApiError(500, null, 'The LoreIQ server returned HTTP 500.'))).toEqual({
      kind: 'other',
      text: 'Something went wrong: The LoreIQ server returned HTTP 500. Press Retry to try again.',
    })
  })

  it('copes with something thrown that is not an Error', () => {
    expect(problemBanner('odd').text).toBe('Something went wrong: odd. Press Retry to try again.')
  })
})
