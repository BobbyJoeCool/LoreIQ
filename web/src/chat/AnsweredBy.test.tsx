// Unit tests for the badge saying who wrote a reply, and the notice after a fallback.
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AnsweredBy } from './AnsweredBy'

describe('AnsweredBy', () => {
  it('names HailIQ and the provider behind it, with the model on hover', () => {
    render(<AnsweredBy answer={{ provider: 'hailiq', via: 'groq', model: 'groq/openai/gpt-oss-20b' }} />)
    expect(screen.getByText('HailIQ · groq')).toHaveAttribute('title', 'Answered by groq/openai/gpt-oss-20b')
    expect(screen.queryByText(/stepped in/)).not.toBeInTheDocument()
  })

  it('names HailIQ alone when it didn’t say more', () => {
    render(<AnsweredBy answer={{ provider: 'hailiq', via: null, model: null }} />)
    expect(screen.getByText('HailIQ')).not.toHaveAttribute('title')
  })

  it('names Ollama, without a notice when nothing went wrong', () => {
    render(<AnsweredBy answer={{ provider: 'ollama', model: 'gemma3:12b', fallback: null }} />)
    expect(screen.getByText('Ollama')).toHaveAttribute('title', 'Answered by gemma3:12b')
    expect(screen.queryByText(/stepped in/)).not.toBeInTheDocument()
  })

  it('says why Ollama stepped in', () => {
    render(<AnsweredBy answer={{ provider: 'ollama', model: 'm', fallback: "Can't reach HailIQ." }} />)
    expect(screen.getByText('Ollama')).toBeInTheDocument()
    expect(screen.getByText("Ollama stepped in for HailIQ: Can't reach HailIQ.")).toBeInTheDocument()
  })

  it('shows nothing for a reply saved before v1.2', () => {
    const { container } = render(<AnsweredBy answer={null} />)
    expect(container).toBeEmptyDOMElement()
  })
})
