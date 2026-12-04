import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import App from './App'

describe('App shell', () => {
  it('shows the LoreIQ header', () => {
    render(<App />)

    expect(screen.getByRole('heading', { level: 1, name: 'LoreIQ' })).toBeInTheDocument()
  })

  it('has a main area for the screens to fill', () => {
    render(<App />)

    expect(screen.getByRole('main')).toBeInTheDocument()
  })
})
