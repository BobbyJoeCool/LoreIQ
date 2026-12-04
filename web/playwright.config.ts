import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'

/**
 * E2E runs the whole stack against a fake Ollama, never a real model. Each API
 * instance serves the built UI itself, exactly as the `loreiq` command does:
 *
 *   fake Ollama :11435  <-  API + UI :8001
 *   (nothing on :9)     <-  API + UI :8002
 *
 * The second stack has an Ollama that genuinely refuses connections, for the
 * "Ollama isn't running" tests (*.down.spec.ts). Ports differ from the dev
 * servers (8000, 5173), so the suite can run while those are up.
 */
const isCI = !!process.env.CI
const dataDir = join(tmpdir(), 'loreiq-e2e')
// Its own build folder, so E2E never overwrites the web/dist that `loreiq` serves.
const uiDir = join(import.meta.dirname, '.e2e', 'dist')

const api = (port: number, ollamaUrl: string, command = 'uv run loreiq') => ({
  command,
  url: `http://127.0.0.1:${port}/api/health`,
  reuseExistingServer: !isCI,
  env: {
    LOREIQ_PORT: String(port),
    LOREIQ_OLLAMA_URL: ollamaUrl,
    LOREIQ_CHAT_MODEL: 'fake-model',
    LOREIQ_DATA_DIR: dataDir,
    LOREIQ_UI_DIR: uiDir,
    LOREIQ_LOG_LEVEL: 'warning',
  },
})

// The first API builds the UI before starting. The second serves the same folder;
// the UI is looked up on every request, and tests only start once :8001 is up.
const buildThenServe = `npx vite build --logLevel warn --outDir ${uiDir} --emptyOutDir && uv run loreiq`

const desktop = devices['Desktop Chrome']
const mobile = devices['Pixel 7']
const downTests = /.*\.down\.spec\.ts/

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? 'github' : 'list',
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', testIgnore: downTests, use: { ...desktop, baseURL: 'http://127.0.0.1:8001' } },
    { name: 'mobile', testIgnore: downTests, use: { ...mobile, baseURL: 'http://127.0.0.1:8001' } },
    { name: 'desktop-down', testMatch: downTests, use: { ...desktop, baseURL: 'http://127.0.0.1:8002' } },
    { name: 'mobile-down', testMatch: downTests, use: { ...mobile, baseURL: 'http://127.0.0.1:8002' } },
  ],
  webServer: [
    {
      command: 'uv run uvicorn fake_ollama:app --app-dir ../tests --port 11435 --log-level warning',
      url: 'http://127.0.0.1:11435/api/tags',
      reuseExistingServer: !isCI,
    },
    api(8001, 'http://127.0.0.1:11435', buildThenServe),
    api(8002, 'http://127.0.0.1:9'),
  ],
})
