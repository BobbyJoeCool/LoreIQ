// Every screen's frame: the header (logo, campaign switcher, section tabs, Settings)
// and main.
import { Link, NavLink, Outlet, useMatch } from 'react-router'
import { parseCampaignId } from '../campaigns/campaign'
import styles from './AppLayout.module.css'
import { CampaignSwitcher } from './CampaignSwitcher'

export function AppLayout() {
  const match = useMatch('/campaigns/:campaignId/*')
  const campaignId = parseCampaignId(match?.params.campaignId)

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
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
          Settings
        </NavLink>
      </header>
      <main className={styles.main}>
        <Outlet />
      </main>
    </div>
  )
}
