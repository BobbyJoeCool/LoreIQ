// What a device that isn't paired sees (D110): the app's page loads, but the API
// refuses it until it scans the pairing QR code on the Mac.
import { useSearchParams } from 'react-router'
import { Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'

/**
 * What an unpaired device sees: how to pair it from the Mac, and that its pairing link was out of
 * date, when it was.
 */
export function PairingScreen() {
  const [params] = useSearchParams()
  const expired = params.get('pairing') === 'expired'

  return (
    <Page>
      <h2 className={pageStyles.heading}>Pair this device</h2>
      {expired && (
        <p role="alert">That pairing link is out of date: scan the QR code again.</p>
      )}
      <p>LoreIQ only answers devices paired with the Mac it runs on. To pair this one:</p>
      <ol>
        <li>On the Mac running LoreIQ, open Settings.</li>
        <li>Scan the QR code under "Phone access" with this device's camera.</li>
      </ol>
      <p className={pageStyles.muted}>
        The device stays paired until someone presses "Unpair all devices" on the Mac.
      </p>
    </Page>
  )
}
