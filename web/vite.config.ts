/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Where /api requests go. The dev server and `vite preview` both forward them,
// so the browser only ever talks to one origin and the API needs no CORS setup.
// (The `loreiq` command, and E2E, serve the built UI from the API itself.)
const apiTarget = process.env.LOREIQ_API_URL ?? 'http://127.0.0.1:8000'

const proxy = { '/api': { target: apiTarget, changeOrigin: true } }

export default defineConfig({
  plugins: [react()],
  // 127.0.0.1, like the API: on macOS "localhost" can resolve to IPv6 only.
  server: { host: '127.0.0.1', proxy },
  preview: { proxy },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: { modules: { classNameStrategy: 'non-scoped' } },
  },
})
