// Vault folder paths, as the UI shows and compares them.

/** The last part of a folder path: the vault's name in Obsidian. */
export function folderName(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() || path
}

/** Paths compared as typed, ignoring surrounding spaces and a trailing slash. The
 *  server resolves the path itself; this only decides whether to ask first. */
export function samePath(a: string, b: string): boolean {
  /** A path without surrounding spaces or a trailing slash. */
  const tidy = (path: string) => path.trim().replace(/\/+$/, '')
  return tidy(a) === tidy(b)
}

/** An obsidian:// link that opens a vault note by its absolute path. */
export function obsidianLink(vaultPath: string, file: string): string {
  return `obsidian://open?path=${encodeURIComponent(`${vaultPath.replace(/\/+$/, '')}/${file}`)}`
}
