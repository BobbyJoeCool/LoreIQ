import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// The `obsidian` module only exists inside Obsidian, so tests use a small stand-in.
export default defineConfig({
  resolve: {
    alias: { obsidian: fileURLToPath(new URL('./test/obsidian.ts', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
