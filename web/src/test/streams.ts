// Helpers for testing code that reads streamed responses.
//
// Real networks deliver a stream in arbitrary chunks: a chunk can end in the
// middle of a JSON line, or even in the middle of a multi-byte character. These
// helpers build a Response whose body arrives in exactly the chunks a test asks
// for, so stream readers can be tested against those cases.

const encoder = new TextEncoder()

/** One NDJSON line per object, joined, as the API sends them. */
export function ndjson(objects: unknown[]): string {
  return objects.map((object) => JSON.stringify(object) + '\n').join('')
}

/**
 * A ReadableStream of the text's UTF-8 bytes, split at the given byte offsets.
 * With no offsets, the whole body arrives as one chunk.
 */
export function byteStream(text: string, splitAt: number[] = []): ReadableStream<Uint8Array> {
  const bytes = encoder.encode(text)
  const cuts = [...new Set([0, ...splitAt, bytes.length])]
    .filter((cut) => cut >= 0 && cut <= bytes.length)
    .sort((a, b) => a - b)
  const chunks = cuts.slice(1).map((end, index) => bytes.slice(cuts[index], end))

  return new ReadableStream({
    /** Send each chunk, then end the stream. */
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
}

type StreamResponseOptions = { splitAt?: number[]; status?: number; contentType?: string }

/** A streamed Response, for stubbing fetch. */
export function streamResponse(
  text: string,
  { splitAt = [], status = 200, contentType = 'application/x-ndjson' }: StreamResponseOptions = {},
): Response {
  return new Response(byteStream(text, splitAt), {
    status,
    headers: { 'Content-Type': contentType },
  })
}

/** Every byte offset, so a test can check a reader against all possible splits. */
export function everyOffset(text: string): number[] {
  return Array.from({ length: encoder.encode(text).length }, (_, index) => index)
}
