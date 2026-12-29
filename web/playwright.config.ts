// Playwright's configuration: the E2E stacks (described below) and the projects that run on each.
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'

/**
 * E2E runs the whole stack against a fake Ollama, never a real model. Each API
 * instance serves the built UI itself, exactly as the `loreiq` command does:
 *
 *   fake Ollama :11435  <-  API + UI :8001   (most tests)
 *   (nothing on :9)     <-  API + UI :8002   (*.down.spec.ts)
 *   fake Ollama :11435  <-  API + UI :8003   (*.firstrun.spec.ts)
 *   fake Ollama :11435  <-  API + UI :8004   (*.settings.spec.ts)
 *   (nothing on :11437) <-  API + UI :8005   (*.ollama.spec.ts)
 *   (nothing on :9)     <-  API + UI :8006   (*.hailiq.spec.ts), with a fake HailIQ :8181
 *   fake Ollama :11435  <-  API + UI :8007   (*.fallback.spec.ts), with the same fake HailIQ
 *
 * The second stack has an Ollama that genuinely refuses connections, for the
 * "Ollama isn't running" tests, and a database of its own: the first stack's
 * search indexer would otherwise embed the notes it imports. The third has a
 * database of its own too, so its tests can see LoreIQ with no campaigns while
 * the others run in parallel. The fourth has its own database and a Live model
 * that isn't installed, so its tests can change the app-wide model settings (and
 * see the missing-model errors) without touching the other stacks' tests. It
 * also listens on the network (LAN access on), for the Phone access section;
 * the browser still reaches it at 127.0.0.1, as this Mac. The fifth starts and
 * stops Ollama itself (step 6.5): tests/e2e_ollama_control.py runs `loreiq` with
 * a fake `ollama` on PATH, which listens on :11437 once Start runs it.
 * The sixth has HailIQ set up (a fake one, never the real gateway) and no Ollama;
 * the seventh has both, for Ollama stepping in when HailIQ fails. The others have
 * it turned off, whatever the developer's .env says.
 * Ports differ from the dev servers (8000, 5173), so the suite can run while
 * those are up.
 */
const isCI = !!process.env.CI
// Tests name their campaigns uniquely and delete them afterwards (see
// e2e/fixtures.ts), so parallel tests on one stack never meet.
const dataDir = join(tmpdir(), 'loreiq-e2e')
const downDataDir = join(tmpdir(), 'loreiq-e2e-down')
const firstRunDataDir = join(tmpdir(), 'loreiq-e2e-firstrun')
const settingsDataDir = join(tmpdir(), 'loreiq-e2e-settings')
const ollamaDataDir = join(tmpdir(), 'loreiq-e2e-ollama')
const hailiqDataDir = join(tmpdir(), 'loreiq-e2e-hailiq')
const fallbackDataDir = join(tmpdir(), 'loreiq-e2e-fallback')
// Its own build folder, so E2E never overwrites the web/dist that `loreiq` serves.
const uiDir = join(import.meta.dirname, '.e2e', 'dist')

/** One API server for a stack: its port, Ollama, data folder and models, serving the built UI. */
const api = (
  port: number,
  ollamaUrl: string,
  command = 'uv run loreiq',
  data = dataDir,
  liveModel = 'fake-model',
  host = '127.0.0.1',
  hailiqUrl = '',
) => ({
  command,
  url: `http://127.0.0.1:${port}/api/health`,
  reuseExistingServer: !isCI,
  env: {
    LOREIQ_HOST: host,
    LOREIQ_PORT: String(port),
    LOREIQ_OLLAMA_URL: ollamaUrl,
    LOREIQ_PREP_MODEL: 'fake-model',
    LOREIQ_LIVE_MODEL: liveModel,
    LOREIQ_EMBED_MODEL: 'fake-embed',
    LOREIQ_DATA_DIR: data,
    LOREIQ_UI_DIR: uiDir,
    LOREIQ_LOG_LEVEL: 'warning',
    HAILIQ_BASE_URL: hailiqUrl, // blank counts as not set up
    HAILIQ_KEY: 'hq-fake-key', // tests/fake_hailiq.py's
  },
})

// The first API builds the UI before starting. The second serves the same folder;
// the UI is looked up on every request, and tests only start once :8001 is up.
const buildThenServe = `npx vite build --logLevel warn --outDir ${uiDir} --emptyOutDir && uv run loreiq`

const desktop = devices['Desktop Chrome']
const mobile = devices['Pixel 7']
const downTests = /.*\.down\.spec\.ts/
const firstRunTests = /.*\.firstrun\.spec\.ts/
const settingsTests = /.*\.settings\.spec\.ts/
const ollamaTests = /.*\.ollama\.spec\.ts/
const hailiqTests = /.*\.hailiq\.spec\.ts/
const fallbackTests = /.*\.fallback\.spec\.ts/
const others = [downTests, firstRunTests, settingsTests, ollamaTests, hailiqTests, fallbackTests]

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? 'github' : 'list',
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', testIgnore: others, use: { ...desktop, baseURL: 'http://127.0.0.1:8001' } },
    { name: 'mobile', testIgnore: others, use: { ...mobile, baseURL: 'http://127.0.0.1:8001' } },
    { name: 'desktop-down', testMatch: downTests, use: { ...desktop, baseURL: 'http://127.0.0.1:8002' } },
    { name: 'mobile-down', testMatch: downTests, use: { ...mobile, baseURL: 'http://127.0.0.1:8002' } },
    // Desktop only: its tests empty and refill the one database, so they can't share it.
    { name: 'firstrun', testMatch: firstRunTests, use: { ...desktop, baseURL: 'http://127.0.0.1:8003' } },
    // Desktop only, for the same reason: the model settings are app-wide.
    { name: 'settings', testMatch: settingsTests, use: { ...desktop, baseURL: 'http://127.0.0.1:8004' } },
    // Desktop only, for the same reason: there's one Ollama to start and stop.
    { name: 'ollama', testMatch: ollamaTests, use: { ...desktop, baseURL: 'http://127.0.0.1:8005' } },
    // Desktop only, for the same reason: the provider choices are app-wide. Two files change
    // them, so they run one at a time.
    { name: 'hailiq', testMatch: hailiqTests, workers: 1, use: { ...desktop, baseURL: 'http://127.0.0.1:8006' } },
    // Desktop only, for the same reason.
    { name: 'fallback', testMatch: fallbackTests, workers: 1, use: { ...desktop, baseURL: 'http://127.0.0.1:8007' } },
  ],
  webServer: [
    {
      command: 'uv run uvicorn fake_ollama:app --app-dir ../tests --port 11435 --log-level warning',
      url: 'http://127.0.0.1:11435/api/tags',
      reuseExistingServer: !isCI,
    },
    {
      command: 'uv run uvicorn fake_hailiq:app --app-dir ../tests --port 8181 --log-level warning',
      port: 8181,
      reuseExistingServer: !isCI,
    },
    api(8001, 'http://127.0.0.1:11435', buildThenServe),
    api(8002, 'http://127.0.0.1:9', 'uv run loreiq', downDataDir),
    api(8003, 'http://127.0.0.1:11435', 'uv run loreiq', firstRunDataDir),
    api(8004, 'http://127.0.0.1:11435', 'uv run loreiq', settingsDataDir, 'fake-missing', '0.0.0.0'),
    api(8005, 'http://127.0.0.1:11437', 'uv run python ../tests/e2e_ollama_control.py', ollamaDataDir),
    api(8006, 'http://127.0.0.1:9', 'uv run loreiq', hailiqDataDir, 'fake-model', '127.0.0.1', 'http://127.0.0.1:8181'),
    api(8007, 'http://127.0.0.1:11435', 'uv run loreiq', fallbackDataDir, 'fake-model', '127.0.0.1', 'http://127.0.0.1:8181'),
  ],
})
