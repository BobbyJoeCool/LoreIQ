import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'

beforeEach(() => {
  const status = {
    ollama: { reachable: true, url: 'u', chat_model: 'fake-model', model_installed: true },
  }
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(status)))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('App shell', () => {
  it('shows the LoreIQ header', async () => {
    render(<App />)

    expect(screen.getByRole('heading', { level: 1, name: 'LoreIQ' })).toBeInTheDocument()
    await screen.findByText(/Ask your Co-DM/)
  })

  it('shows the chat screen in the main area', async () => {
    render(<App />)

    expect(screen.getByRole('main')).toContainElement(
      await screen.findByRole('textbox', { name: 'Message the Co-DM' }),
    )
  })
})
