// When a saved chat was last active, as the History screen shows it.

/** A time of day, such as "10:44 PM". */
const time = (date: Date) => date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

/** Midnight at the start of the date's day, as a timestamp. */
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

/** "Dec 6", or "Dec 6, 2025" in another year, in this device's time zone. */
export function dayLabel(stamp: string, now: Date = new Date()): string {
  const date = new Date(stamp)
  if (Number.isNaN(date.getTime())) return stamp
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  })
}

/** A Live day's title: the model's, or "Live — Dec 6" until it has one (D136). */
export function liveDayTitle(day: { title: string | null; started_at: string }, now?: Date): string {
  return day.title ?? `Live — ${dayLabel(day.started_at, now)}`
}
