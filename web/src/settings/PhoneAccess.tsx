// Settings → Phone access (Mac only): the phone address and the QR code that pairs
// a phone with it, one per address (D55, D109, D114), or how to turn LAN access on.
import { useId, useState } from 'react'
import type { LanInfo } from '../api/client'
import { useLan, useUnpairAll } from '../api/queries'
import formStyles from '../campaigns/CampaignForm.module.css'
import { Dialog } from '../ui/Dialog'
import pageStyles from '../ui/Page.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import styles from './SettingsScreen.module.css'

/** Settings' Phone access section: turn LAN access on or off, and show the pairing codes while it's on. */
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

type PairingCodeProps = { url: string; svg: string; title: string; hint: string }

/** A QR code that pairs a phone, with the address it opens and a hint. */
function PairingCode({ url, svg, title, hint }: PairingCodeProps) {
  return (
    <figure className={styles.code}>
      <img
        className={styles.qr}
        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
        alt={`QR code that pairs a phone and opens ${url}`}
      />
      <figcaption className={styles.codeText}>
        <strong>{title}</strong>
        <span className={styles.url}>{url}</span>
        <span className={formStyles.hint}>{hint}</span>
      </figcaption>
    </figure>
  )
}

type LanOnProps = { info: LanInfo; refreshing: boolean; onRefresh: () => void }

/** LAN access while it's on: a pairing code for each address the Mac has, Refresh, and Unpair all phones. */
function LanOn({ info, refreshing, onRefresh }: LanOnProps) {
  const unpair = useUnpairAll()
  const [confirming, setConfirming] = useState(false)

  return (
    <>
      <p>
        Scan a code with the phone's camera, on the same Wi-Fi as this Mac. It opens LoreIQ and
        pairs the phone, which stays paired from then on. A phone is paired at the address it
        scanned: scan the other code too to use both.
      </p>
      <div className={styles.codes}>
        {info.address_url && info.address_qr_svg ? (
          <PairingCode
            url={info.address_url}
            svg={info.address_qr_svg}
            title="By IP address"
            hint="Works on every phone. If the router gives this Mac a new address, scan again."
          />
        ) : (
          <div className={styles.warning} role="alert">
            <p>
              This Mac has no network address right now, so a phone can't reach it by IP. Connect
              it to Wi-Fi, then press Refresh.
            </p>
            <button type="button" disabled={refreshing} onClick={onRefresh}>
              {refreshing ? 'Checking…' : 'Refresh'}
            </button>
          </div>
        )}
        {info.name_url && info.name_qr_svg && (
          <PairingCode
            url={info.name_url}
            svg={info.name_qr_svg}
            title="By name"
            hint="Keeps working when the router gives this Mac a new address. iPhones open it; some Android phones can't."
          />
        )}
      </div>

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
