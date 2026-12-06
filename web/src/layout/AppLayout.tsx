// Every screen's frame: the header (logo, campaign switcher, section tabs, Settings)
// and main. On a phone, the Live screen's header shrinks to one row (D107).
import { Link, NavLink, Outlet, useMatch } from 'react-router'
import { parseCampaignId } from '../campaigns/campaign'
import styles from './AppLayout.module.css'
import { CampaignSwitcher } from './CampaignSwitcher'

export function AppLayout() {
  const match = useMatch('/campaigns/:campaignId/*')
  const campaignId = parseCampaignId(match?.params.campaignId)
  const live = useMatch('/campaigns/:campaignId/live') !== null

  return (
    <div className={styles.shell}>
      <header className={styles.header} data-compact={live || undefined}>
        <h1 className={styles.title}>
          <Link to="/">LoreIQ</Link>
        </h1>
        {campaignId !== null && (
          <>
            <CampaignSwitcher campaignId={campaignId} />
            <nav className={styles.tabs} aria-label="Campaign sections">
              <NavLink to={`/campaigns/${campaignId}/chat`} className={styles.tab}>
                Chat
              </NavLink>
              <NavLink to={`/campaigns/${campaignId}/live`} className={styles.tab}>
                Live
              </NavLink>
              <NavLink to={`/campaigns/${campaignId}/lore`} className={styles.tab}>
                Lore
              </NavLink>
            </nav>
          </>
        )}
        <NavLink to="/settings" className={`${styles.tab} ${styles.settings}`}>
          <span aria-hidden="true" className={styles.gear}>
            ⚙&#xFE0E;
          </span>
          <span className={styles.settingsLabel}>Settings</span>
        </NavLink>
      </header>
      <main className={styles.main}>
        <Outlet />
      </main>
    </div>
  )
}
