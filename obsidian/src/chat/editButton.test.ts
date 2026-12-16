import { describe, expect, it } from 'vitest'
import { MAX_REQUEST } from '../edit/flow'
import { editButton, fillButton } from './editButton'

const borin = { path: 'People/Borin Ironhand.md', name: 'Borin Ironhand' }

describe('editButton', () => {
  it('suggests the typed edit to the open note', () => {
    expect(editButton(borin, 'add a rumor about the mayor', true)).toEqual({
      enabled: true,
      hint: 'Suggest this edit to Borin Ironhand (or its selection)',
    })
  })

  it("is off while LoreIQ isn't there", () => {
    expect(editButton(borin, 'add a rumor', false)).toEqual({ enabled: false, hint: 'Edit note needs LoreIQ running' })
  })

  it('is off with no note open', () => {
    expect(editButton(null, 'add a rumor', true)).toEqual({ enabled: false, hint: 'Open a note to edit it' })
  })

  it.each(['', '   \n'])('is off with nothing typed (%j), and says what to do', (draft) => {
    expect(editButton(borin, draft, true)).toEqual({
      enabled: false,
      hint: 'Type what should change in Borin Ironhand, then press Edit note',
    })
  })

  it('takes a request at the limit, and not one past it', () => {
    expect(editButton(borin, 'x'.repeat(MAX_REQUEST), true).enabled).toBe(true)
    expect(editButton(borin, ` ${'x'.repeat(MAX_REQUEST)} `, true).enabled).toBe(true)
    expect(editButton(borin, 'x'.repeat(MAX_REQUEST + 1), true)).toEqual({
      enabled: false,
      hint: `An edit request is up to ${MAX_REQUEST} characters`,
    })
  })
})

describe('fillButton', () => {
  it('fills out the open note', () => {
    expect(fillButton(borin, true)).toEqual({
      enabled: true,
      hint: 'Fill the empty headings and fields of Borin Ironhand from its template',
    })
  })

  it("is off while LoreIQ isn't there, or with no note open", () => {
    expect(fillButton(borin, false)).toEqual({ enabled: false, hint: 'Fill template needs LoreIQ running' })
    expect(fillButton(null, true)).toEqual({ enabled: false, hint: 'Open a note made from a template to fill it out' })
  })
})
