// How the Settings screen words sizes, keep-alives and models.
import type { KeepAlive, MemoryCheck, ModelInfo } from '../api/client'

const KEEP_ALIVE_LABELS: Record<KeepAlive, string> = {
  '5m': '5 minutes',
  '15m': '15 minutes',
  '30m': '30 minutes',
  '1h': '1 hour',
  '2h': '2 hours',
}

/** A keep-alive as words, such as "30 minutes". */
export const keepAliveLabel = (keepAlive: KeepAlive) => KEEP_ALIVE_LABELS[keepAlive]

/** A size in GB: one decimal under 10, whole above. */
const round = (value: number) => `${value < 10 ? value.toFixed(1) : Math.round(value)} GB`

/** Bytes as gigabytes, the way `ollama list` shows model sizes (1 GB = 10⁹ bytes). */
export const gigabytes = (bytes: number) => round(bytes / 1e9)

/** Memory as the computer reports it (1 GB = 2³⁰ bytes), so a 24 GB Mac reads 24 GB. */
export const memoryGigabytes = (bytes: number) => round(bytes / 2 ** 30)

/** "gemma3:4b (3.3 GB, 4.3B), recommended": what a model option says. */
export function modelLabel(model: ModelInfo, mode: 'prep' | 'live'): string {
  const details = [gigabytes(model.size), model.parameter_size].filter(Boolean).join(', ')
  const recommended = model.recommended.includes(mode) ? ', recommended' : ''
  return `${model.name} (${details})${recommended}`
}

/** The memory line under the two models: a warning when they may not fit. */
export function memoryText(memory: MemoryCheck): string {
  const needed = memoryGigabytes(memory.needed)
  const limit = memoryGigabytes(memory.limit)
  const total = memoryGigabytes(memory.total)
  if (memory.fits) {
    return `Both models together need about ${needed}, within the ${limit} LoreIQ plans to use (three quarters of this computer's ${total}).`
  }
  return `These two models may not fit in memory together: they need about ${needed}, more than the ${limit} LoreIQ plans to use (three quarters of this computer's ${total}). Ollama may unload one to load the other, which makes switching modes slow. A smaller model for one mode avoids that.`
}
