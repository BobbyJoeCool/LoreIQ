import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'

/**
 * E2E runs the whole stack against a fake Ollama, never a real model:
 *
 *   fake Ollama :11435  <-  API :8001  <-  built UI (vite preview) :4173
 *   (nothing on :9)     <-  API :8002  <-  built UI (vite preview) :4174
 *
 * The second stack has an Ollama that genuinely refuses connections, for the
 * "Ollama isn't running" tests (*.down.spec.ts). Ports differ from the dev
 * servers (8000, 5173), so the suite can run while those are up.
 */
const isCI = !!process.env.CI
const dataDir = join(tmpdir(), 'loreiq-e2e')

const api = (port: number, ollamaUrl: string) => ({
  command: 'uv run python -m loreiq_core',
  url: `http://127.0.0.1:${port}/api/health`,
  reuseExistingServer: !isCI,
  env: {
    LOREIQ_PORT: String(port),
    LOREIQ_OLLAMA_URL: ollamaUrl,
    LOREIQ_CHAT_MODEL: 'fake-model',
    LOREIQ_DATA_DIR: dataDir,
    LOREIQ_LOG_LEVEL: 'warning',
  },
})

// Each preview builds into its own folder so the two never race on one dist/.
// --bypass-lock: Vite 8 otherwise allows only one preview server per project.
// --host 127.0.0.1: on macOS "localhost" can resolve to IPv6 only.
const preview = (port: number, apiPort: number, name: string) => ({
  command: `npx vite build --logLevel warn --outDir .e2e/${name} && npx vite preview --outDir .e2e/${name} --host 127.0.0.1 --port ${port} --strictPort --bypass-lock`,
  url: `http://127.0.0.1:${port}`,
  reuseExistingServer: !isCI,
  env: { LOREIQ_API_URL: `http://127.0.0.1:${apiPort}` },
})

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
    { name: 'desktop', testIgnore: downTests, use: { ...desktop, baseURL: 'http://127.0.0.1:4173' } },
    { name: 'mobile', testIgnore: downTests, use: { ...mobile, baseURL: 'http://127.0.0.1:4173' } },
    { name: 'desktop-down', testMatch: downTests, use: { ...desktop, baseURL: 'http://127.0.0.1:4174' } },
    { name: 'mobile-down', testMatch: downTests, use: { ...mobile, baseURL: 'http://127.0.0.1:4174' } },
  ],
  webServer: [
    {
      command: 'uv run uvicorn fake_ollama:app --app-dir ../tests --port 11435 --log-level warning',
      url: 'http://127.0.0.1:11435/api/tags',
      reuseExistingServer: !isCI,
    },
    api(8001, 'http://127.0.0.1:11435'),
    api(8002, 'http://127.0.0.1:9'),
    preview(4173, 8001, 'main'),
    preview(4174, 8002, 'down'),
  ],
})
