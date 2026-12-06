// Settings → Phone access (Mac only): the phone address and the QR code that pairs
// a phone with it (D55, D109), or how to turn LAN access on.
import { useId, useState } from 'react'
import type { LanInfo } from '../api/client'
import { useLan, useUnpairAll } from '../api/queries'
import formStyles from '../campaigns/CampaignForm.module.css'
import { Dialog } from '../ui/Dialog'
import pageStyles from '../ui/Page.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import styles from './SettingsScreen.module.css'

export function PhoneAccess() {
  const headingId = useId()
  const lan = useLan(true)

  return (
    <section className={`${styles.section} ${styles.later}`} aria-labelledby={headingId}>
      <h3 id={headingId} className={styles.heading}>
        Phone access
      </h3>
      {lan.isPending ? (
        <p className={pageStyles.muted} role="status">
          Loading…
        </p>
      ) : lan.isError ? (
        <QueryProblem
          error={lan.error}
          retrying={lan.isFetching}
          onRetry={() => void lan.refetch()}
        />
      ) : lan.data.enabled ? (
        <LanOn info={lan.data} refreshing={lan.isFetching} onRefresh={() => void lan.refetch()} />
      ) : (
        <p>
          LAN access is off, so only this Mac can open LoreIQ. To use it from a phone on the same
          Wi-Fi, quit LoreIQ and start it again with <code>loreiq --lan</code>.
        </p>
      )}
    </section>
  )
}

type LanOnProps = { info: LanInfo; refreshing: boolean; onRefresh: () => void }

function LanOn({ info, refreshing, onRefresh }: LanOnProps) {
  const unpair = useUnpairAll()
  const [confirming, setConfirming] = useState(false)

  return (
    <>
      {info.qr_svg && info.address_url ? (
        <div className={styles.pairing}>
          <img
            className={styles.qr}
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(info.qr_svg)}`}
            alt={`QR code that pairs a phone and opens ${info.address_url}`}
          />
          <div className={styles.pairingText}>
            <p>
              Scan this with the phone's camera, on the same Wi-Fi as this Mac. It opens LoreIQ
              and pairs the phone, which stays paired from then on.
            </p>
            <p>
              Address: <strong>{info.address_url}</strong>
            </p>
            {info.name_url && (
              <p className={formStyles.hint}>
                Also <strong>{info.name_url}</strong>, which keeps working if the router gives
                this Mac a new address (some Android phones can't open .local addresses). A
                phone has to be paired by the QR code first.
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className={styles.warning} role="alert">
          <p>
            This Mac has no network address right now, so a phone can't reach it. Connect it to
            Wi-Fi, then press Refresh.
          </p>
          <button type="button" disabled={refreshing} onClick={onRefresh}>
            {refreshing ? 'Checking…' : 'Refresh'}
          </button>
        </div>
      )}

      <p className={formStyles.hint}>
        Over plain HTTP a phone's browser won't keep its screen on; the Live screen says so.
      </p>

      <div className={styles.footer}>
        <button type="button" data-danger onClick={() => setConfirming(true)}>
          Unpair all devices
        </button>
      </div>

      {confirming && (
        <Dialog title="Unpair all devices" onClose={() => setConfirming(false)}>
          <div className={formStyles.form}>
            <p>
              Every paired phone or tablet loses access to LoreIQ and has to scan the new QR code
              to pair again.
            </p>
            {unpair.error && (
              <p className={formStyles.error} role="alert">
                Couldn't unpair: {unpair.error.message}
              </p>
            )}
            <div className={formStyles.actions}>
              <button
                type="button"
                className={formStyles.secondary}
                onClick={() => setConfirming(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                data-danger
                disabled={unpair.isPending}
                onClick={() => unpair.mutate(undefined, { onSuccess: () => setConfirming(false) })}
              >
                {unpair.isPending ? 'Unpairing…' : 'Unpair all devices'}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
