/** An id from the URL (/campaigns/:id, .../lore/:entryId), or null when it isn't
 *  a positive whole number, so the screen can say "not found" without asking the API. */
export function parseId(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}
