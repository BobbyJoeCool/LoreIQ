/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Where /api requests go. The dev server and `vite preview` both forward them,
// so the browser only ever talks to one origin and the API needs no CORS setup.
// E2E runs point this at their own API instances.
const apiTarget = process.env.LOREIQ_API_URL ?? 'http://127.0.0.1:8000'

const proxy = { '/api': { target: apiTarget, changeOrigin: true } }

export default defineConfig({
  plugins: [react()],
  server: { proxy },
  preview: { proxy },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: { modules: { classNameStrategy: 'non-scoped' } },
  },
})
