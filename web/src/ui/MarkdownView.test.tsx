// Unit tests for MarkdownView's links: app paths stay in the app, others are ordinary links.
import { render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, it } from 'vitest'
import { MarkdownView } from './MarkdownView'

function show(text: string) {
  const router = createMemoryRouter([{ path: '*', element: <MarkdownView text={text} /> }])
  render(<RouterProvider router={router} />)
  return router
}

describe('MarkdownView links', () => {
  it('follows an app path without reloading the page', async () => {
    const router = show('[Borin](</campaigns/1/lore/7>)')

    screen.getByRole('link', { name: 'Borin' }).click()

    await expect.poll(() => router.state.location.pathname).toBe('/campaigns/1/lore/7')
  })

  it('leaves other links as ordinary links', () => {
    show('[Docs](https://example.com) and [elsewhere](//example.com/x)')

    expect(screen.getByRole('link', { name: 'Docs' })).toHaveAttribute('href', 'https://example.com')
    expect(screen.getByRole('link', { name: 'elsewhere' })).toHaveAttribute('href', '//example.com/x')
  })
})
