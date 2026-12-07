// Every screen's frame: the header (logo, campaign switcher, section tabs, Settings)
// and main. On a phone, the Live screen's header shrinks to one row (D107). A device
// that isn't paired sees only the pairing screen (D110).
import { Link, NavLink, Outlet, useMatch } from 'react-router'
import { useAccess } from '../api/queries'
import { parseCampaignId } from '../campaigns/campaign'
import styles from './AppLayout.module.css'
import { CampaignSwitcher } from './CampaignSwitcher'
import { PairingScreen } from './PairingScreen'

export function AppLayout() {
  const match = useMatch('/campaigns/:campaignId/*')
  const campaignId = parseCampaignId(match?.params.campaignId)
  const live = useMatch('/campaigns/:campaignId/live') !== null
  const unpaired = useAccess().data?.device === 'unpaired'

  return (
    <div className={styles.shell}>
      <header className={styles.header} data-compact={live || undefined}>
        <h1 className={styles.title}>
          <Link to="/">LoreIQ</Link>
        </h1>
        {campaignId !== null && !unpaired && (
          <>
            <CampaignSwitcher campaignId={campaignId} />
            <nav className={styles.tabs} aria-label="Campaign sections">
              <NavLink to={`/campaigns/${campaignId}/chat`} className={styles.tab}>
                Chat
              </NavLink>
              <NavLink to={`/campaigns/${campaignId}/history`} className={styles.tab}>
                History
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
        {!unpaired && (
          <NavLink to="/settings" className={`${styles.tab} ${styles.settings}`}>
            <span aria-hidden="true" className={styles.gear}>
              ⚙&#xFE0E;
            </span>
            <span className={styles.settingsLabel}>Settings</span>
          </NavLink>
        )}
      </header>
      <main className={styles.main}>
        {unpaired ? <PairingScreen /> : <Outlet />}
      </main>
    </div>
  )
}
