// Reads a stream of JSON Lines (one JSON value per line) as it arrives.
//
// A network chunk can end anywhere: in the middle of a line, or in the middle
// of a multi-byte character (an accented fantasy name, say). The decoder keeps
// partial characters between chunks and the buffer keeps partial lines.

export class StreamParseError extends Error {
  constructor(line: string) {
    super(`Couldn't read a line of the reply: ${line.slice(0, 80)}`)
    this.name = 'StreamParseError'
  }
}

/** One line as JSON; a line that isn't throws StreamParseError. */
function parse(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    throw new StreamParseError(line)
  }
}

/**
 * Yield each line of a streamed newline-delimited JSON body as it arrives, and the last line even
 * without a newline.
 */
export async function* readJsonLines(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<unknown, void, undefined> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let finished = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.trim()) yield parse(line)
        newline = buffer.indexOf('\n')
      }
    }
    buffer += decoder.decode()
    if (buffer.trim()) yield parse(buffer)
    finished = true
  } finally {
    // Stopped early (the caller broke out, or an error): stop the download too.
    if (!finished) await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
