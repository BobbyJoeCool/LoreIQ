// The web app's JSON Lines reader, shared rather than copied: esbuild bundles it into main.js,
// so a fix there reaches both clients.
export { readJsonLines, StreamParseError } from '../../../web/src/api/ndjson'
