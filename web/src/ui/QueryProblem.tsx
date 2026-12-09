// The banner shown in place of a screen whose data didn't load.
import { StatusBanner } from './StatusBanner'
import { problemBanner } from './problem'

type Props = { error: unknown; retrying: boolean; onRetry: () => void }

/** In place of a screen whose data didn't load: the banner, with Retry. */
export function QueryProblem({ error, retrying, onRetry }: Props) {
  return <StatusBanner banner={problemBanner(error)} checking={retrying} onRetry={onRetry} />
}
