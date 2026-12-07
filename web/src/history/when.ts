// When a saved chat was last active, as the History screen shows it.

const time = (date: Date) => date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

const dayStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

/** "Today 3:42 PM", "Yesterday 9:10 PM", "Dec 3", or "Dec 3, 2025" in another year,
 *  in this device's time zone. An unreadable stamp is shown as it came. */
export function lastActive(stamp: string, now: Date = new Date()): string {
  const date = new Date(stamp)
  if (Number.isNaN(date.getTime())) return stamp
  const today = dayStart(now)
  const day = dayStart(date)
  if (day === today) return `Today ${time(date)}`
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime()
  if (day === yesterday) return `Yesterday ${time(date)}`
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  })
}
