// Unit tests for Sources: the notes a reply used, and why each was picked.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import type { Source } from '../api/client'
import { Sources } from './Sources'

function source(id: number, name: string, reasons: Source['reasons'] = [{ kind: 'keyword', via: null }]): Source {
  return { id, name, type: 'npc', dm_only: false, score: 0.0312, reasons }
}

function show(entries: Source[], searchNote: string | null = null) {
  render(
    <MemoryRouter>
      <Sources campaignId={7} sources={{ entries, searchNote, answer: null }} />
    </MemoryRouter>,
  )
}

describe('Sources', () => {
  it('names each note used, linked to its entry', () => {
    show([source(3, 'Borin Ironhand'), source(4, 'Brinemoor')])

    const line = screen.getByText(/^Used:/)
    expect(line).toHaveTextContent('Used: Borin Ironhand, Brinemoor')
    expect(within(line).getByRole('link', { name: 'Borin Ironhand' })).toHaveAttribute(
      'href',
      '/campaigns/7/lore/3',
    )
  })

  it('names the first five, then says how many more', () => {
    show(Array.from({ length: 8 }, (_, i) => source(i + 1, `Note ${i + 1}`)))

    const line = screen.getByText(/^Used:/)
    expect(line).toHaveTextContent('Used: Note 1, Note 2, Note 3, Note 4, Note 5 +3 more')
    expect(within(line).getAllByRole('link')).toHaveLength(5)
  })

  it('lists every note with why it was picked behind a toggle', async () => {
    show(
      [
        source(3, 'Borin Ironhand', [
          { kind: 'named', via: null },
          { kind: 'meaning', via: null },
        ]),
        source(4, 'Brinemoor', [{ kind: 'linked', via: 'Borin Ironhand' }]),
      ],
      "Can't reach Ollama.",
    )

    await userEvent.click(screen.getByText('Why these notes'))

    const items = screen.getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('Borin Ironhand: named in your message, close in meaning (0.031)')
    expect(items[1]).toHaveTextContent('Brinemoor: linked from Borin Ironhand')
    expect(screen.getByText(/Searched by names and keywords only: Can't reach Ollama\./)).toBeVisible()
  })

  it('says a recap read by a Prep action is a session recap', async () => {
    show([source(5, 'Session 2', [{ kind: 'recap', via: null }])])

    await userEvent.click(screen.getByText('Why these notes'))

    expect(screen.getByRole('listitem')).toHaveTextContent('Session 2: a session recap')
  })

  it('says the note open in Obsidian was put first', async () => {
    show([source(6, 'Borin Ironhand', [{ kind: 'open', via: null }, { kind: 'named', via: null }])])

    await userEvent.click(screen.getByText('Why these notes'))

    expect(screen.getByRole('listitem')).toHaveTextContent(
      'Borin Ironhand: the note open in Obsidian, named in your message',
    )
  })

  it('says so when no notes were used', () => {
    show([])

    expect(screen.getByText('No campaign notes used')).toBeInTheDocument()
    expect(screen.queryByText(/^Used:/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Searched by names and keywords only/)).not.toBeInTheDocument()
  })

  it('says why search was limited when no notes were found', () => {
    show([], "Can't reach Ollama.")

    expect(screen.getByText('No campaign notes used')).toBeInTheDocument()
    expect(screen.getByText("Searched by names and keywords only: Can't reach Ollama.")).toBeVisible()
  })
})
