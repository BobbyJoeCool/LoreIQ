// The header's campaign button. Its list holds the other campaigns, then
// "All campaigns…". Picking one keeps the section (Chat, Lore) you were in.
import { useEffect, useId, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { useCampaigns } from '../api/queries'
import styles from './CampaignSwitcher.module.css'

/**
 * The header's campaign menu: switch to another campaign on the same tab, or open the list. Escape
 * or a click outside closes it.
 */
export function CampaignSwitcher({ campaignId }: { campaignId: number }) {
  const campaigns = useCampaigns()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const listId = useId()
  // /campaigns/3/lore/12 → "lore": the same section in the other campaign.
  const section = useLocation().pathname.split('/')[3] || 'chat'

  const current = campaigns.data?.find((campaign) => campaign.id === campaignId)
  const name = current?.name ?? 'Campaigns'
  const others = campaigns.data?.filter((campaign) => campaign.id !== campaignId) ?? []

  useEffect(() => {
    if (!open) return
    /** Close the menu on a click outside it. */
    const onPointer = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    return () => document.removeEventListener('mousedown', onPointer)
  }, [open])

  return (
    <div
      ref={root}
      className={styles.switcher}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          setOpen(false)
          button.current?.focus()
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className={styles.button}
        aria-expanded={open}
        aria-controls={listId}
        aria-label={`Switch campaign, current: ${name}`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={styles.name}>{name}</span>
        <span aria-hidden="true" className={styles.caret}>
          ▾
        </span>
      </button>
      {open && (
        <ul id={listId} className={styles.list}>
          {others.map((campaign) => (
            <li key={campaign.id}>
              <Link
                to={`/campaigns/${campaign.id}/${section}`}
                className={styles.link}
                onClick={() => setOpen(false)}
              >
                {campaign.name}
              </Link>
            </li>
          ))}
          <li className={others.length > 0 ? styles.divided : undefined}>
            <Link to="/campaigns" className={styles.link} onClick={() => setOpen(false)}>
              All campaigns…
            </Link>
          </li>
        </ul>
      )}
    </div>
  )
}
