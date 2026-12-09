// Unit tests for CampaignForm: trimming, limits and saving.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ApiError, ApiUnreachableError } from '../api/client'
import { campaign } from '../test/fakeApi'
import { CampaignForm } from './CampaignForm'

const setup = (save = vi.fn(async () => campaign(1, 'Zaonus'))) => {
  const onSaved = vi.fn()
  render(<CampaignForm submitLabel="Create campaign" save={save} onSaved={onSaved} />)
  return {
    save,
    onSaved,
    name: screen.getByRole('textbox', { name: 'Name' }),
    description: screen.getByRole('textbox', { name: /Description/ }),
    submit: screen.getByRole('button', { name: 'Create campaign' }),
  }
}

describe('CampaignForm', () => {
  it('disables submit until the name has more than spaces', async () => {
    const form = setup()

    expect(form.submit).toBeDisabled()
    await userEvent.type(form.name, '   ')
    expect(form.submit).toBeDisabled()
    await userEvent.type(form.name, 'Z')
    expect(form.submit).toBeEnabled()
  })

  it('trims both fields before saving, then reports the saved campaign', async () => {
    const form = setup()

    await userEvent.type(form.name, '  Zaonus  ')
    await userEvent.type(form.description, '  A world.  ')
    await userEvent.click(form.submit)

    expect(form.save).toHaveBeenCalledWith({ name: 'Zaonus', description: 'A world.' })
    expect(form.onSaved).toHaveBeenCalledWith(campaign(1, 'Zaonus'))
  })

  it('stops typing at the API limits and says the Co-DM reads the description', () => {
    const form = setup()

    expect(form.name).toHaveAttribute('maxLength', '60')
    expect(form.description).toHaveAttribute('maxLength', '2000')
    expect(form.description).toHaveAccessibleDescription(/The Co-DM reads this/)
  })

  it('shows Saving… and blocks a second submit while saving', async () => {
    let finish!: () => void
    const save = vi.fn(
      () => new Promise<ReturnType<typeof campaign>>((resolve) => (finish = () => resolve(campaign(1, 'Z')))),
    )
    const form = setup(save)

    await userEvent.type(form.name, 'Zaonus')
    await userEvent.click(form.submit)

    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await userEvent.type(form.name, '{Enter}')
    expect(save).toHaveBeenCalledTimes(1)
    finish()
    await vi.waitFor(() => expect(form.onSaved).toHaveBeenCalled())
  })

  it('explains an unreachable server and lets the user try again', async () => {
    const form = setup(vi.fn(async () => Promise.reject(new ApiUnreachableError())))

    await userEvent.type(form.name, 'Zaonus')
    await userEvent.click(form.submit)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Can't reach the LoreIQ server. Make sure it's running, then try again.",
    )
    expect(form.submit).toBeEnabled()
    expect(form.onSaved).not.toHaveBeenCalled()
  })

  it('shows any other server error as a form error', async () => {
    const form = setup(
      vi.fn(async () => Promise.reject(new ApiError(500, null, 'The LoreIQ server returned HTTP 500'))),
    )

    await userEvent.type(form.name, 'Zaonus')
    await userEvent.click(form.submit)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't save the campaign: The LoreIQ server returned HTTP 500",
    )
  })
})
