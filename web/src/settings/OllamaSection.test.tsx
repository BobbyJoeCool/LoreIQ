// Unit tests for Settings' Ollama section: its state, Start and Stop.
import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeApi } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

const section = () => screen.findByRole('region', { name: 'Ollama' })

describe('Settings → Ollama', () => {
  it('an Ollama started outside LoreIQ shows as running, with no Stop', async () => {
    fakeApi()
    renderRoute('/settings')

    const ollama = await section()
    expect(await within(ollama).findByText(/Running outside LoreIQ/)).toBeInTheDocument()
    expect(within(ollama).queryByRole('button', { name: 'Stop Ollama' })).not.toBeInTheDocument()
    expect(within(ollama).queryByRole('button', { name: 'Start Ollama' })).not.toBeInTheDocument()
  })

  it('Start runs it as LoreIQ’s own, and Stop ends it', async () => {
    const api = fakeApi()
    api.ollama = { ...api.ollama, state: 'stopped' }
    renderRoute('/settings')

    const ollama = await section()
    expect(await within(ollama).findByText('Stopped.')).toBeInTheDocument()
    await userEvent.click(within(ollama).getByRole('button', { name: 'Start Ollama' }))
    expect(await within(ollama).findByText(/LoreIQ started it/)).toBeInTheDocument()

    await userEvent.click(within(ollama).getByRole('button', { name: 'Stop Ollama' }))
    expect(await within(ollama).findByText('Stopped.')).toBeInTheDocument()
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual(
      expect.arrayContaining(['POST /api/ollama/start', 'POST /api/ollama/stop']),
    )
  })

  it('Start asks for the installed models again', async () => {
    const api = fakeApi()
    api.ollama = { ...api.ollama, state: 'stopped' }
    renderRoute('/settings')
    const listed = () => api.calls.filter((call) => call.path === '/api/model-settings').length

    const ollama = await section()
    await waitFor(() => expect(listed()).toBe(1))
    await userEvent.click(await within(ollama).findByRole('button', { name: 'Start Ollama' }))

    await waitFor(() => expect(listed()).toBe(2))
  })

  it('a paired phone may Start but never sees Stop', async () => {
    const api = fakeApi()
    api.device = 'paired'
    api.ollama = { ...api.ollama, state: 'stopped' }
    renderRoute('/settings')

    const ollama = await section()
    await userEvent.click(await within(ollama).findByRole('button', { name: 'Start Ollama' }))

    expect(await within(ollama).findByText(/LoreIQ started it/)).toBeInTheDocument()
    expect(within(ollama).queryByRole('button', { name: 'Stop Ollama' })).not.toBeInTheDocument()
  })

  it('says why there’s no Start when Ollama isn’t installed', async () => {
    const api = fakeApi()
    api.ollama = { ...api.ollama, state: 'stopped', can_start: false, control: 'not_installed' }
    renderRoute('/settings')

    const ollama = await section()
    expect(await within(ollama).findByText(/can't find Ollama on this Mac/)).toBeInTheDocument()
    expect(within(ollama).getByRole('link', { name: 'ollama.com' })).toHaveAttribute(
      'href',
      'https://ollama.com',
    )
    expect(within(ollama).queryByRole('button', { name: 'Start Ollama' })).not.toBeInTheDocument()
  })

  it('an Ollama on another machine, or another platform, is started there', async () => {
    const api = fakeApi()
    api.ollama = { ...api.ollama, state: 'stopped', can_start: false, control: 'remote' }
    renderRoute('/settings')
    expect(await within(await section()).findByText(/on another machine/)).toBeInTheDocument()
    cleanup()

    api.ollama = { ...api.ollama, control: 'unsupported' }
    renderRoute('/settings')
    const ollama = await section()
    expect(await within(ollama).findByText(/only on macOS/)).toBeInTheDocument()
    expect(within(ollama).getByText('ollama serve').tagName).toBe('CODE')
  })

  it('a failed start says why', async () => {
    const api = fakeApi()
    api.ollama = { ...api.ollama, state: 'stopped' }
    api.ollamaStartError = {
      status: 504,
      code: 'ollama_start_timeout',
      message: "Ollama didn't answer within 15 seconds, so LoreIQ stopped it.",
    }
    renderRoute('/settings')

    const ollama = await section()
    await userEvent.click(await within(ollama).findByRole('button', { name: 'Start Ollama' }))

    expect(await within(ollama).findByRole('alert')).toHaveTextContent(
      "Ollama didn't answer within 15 seconds",
    )
    expect(within(ollama).getByText('Stopped.')).toBeInTheDocument()
  })

  it('Check again asks once more', async () => {
    const api = fakeApi()
    renderRoute('/settings')

    const ollama = await section()
    await within(ollama).findByText(/Running outside LoreIQ/)
    api.ollama = { ...api.ollama, state: 'stopped' }
    await userEvent.click(within(ollama).getByRole('button', { name: 'Check again' }))

    expect(await within(ollama).findByText('Stopped.')).toBeInTheDocument()
  })
})
