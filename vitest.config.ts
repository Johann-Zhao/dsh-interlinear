import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      // DSH supplies this module in the browser; node tests use the same
      // behaviour-preserving stub as the headless browser suite.
      '@deepseek-ai/dsh-client-ui-primitives': fileURLToPath(
        new URL('./tests/browser/primitives-stub.tsx', import.meta.url),
      ),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
})
