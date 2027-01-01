/// <reference types="vitest" />
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    // Electron 35 ships Chromium 132 — matching the target lets Vite skip
    // transpiling syntax the runtime already understands.
    target: 'chrome132',
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  test: {
    globals: true,
    environment: 'happy-dom',
    include: ['tests/**/*.{test,spec}.{ts,tsx}'],
    setupFiles: ['./tests/setup.ts'],
    // The coverage-instrumented CI runners are slow enough that multi-step
    // keyboard tests (compare-pane swaps, sync-lock toggles) can brush the 5 s
    // default; 15 s is headroom, not a delay — fast runs finish in milliseconds.
    testTimeout: 15000,
    coverage: {
      // Measurement, not enforcement: the value is seeing what the suite
      // actually exercises — gatekeeping thresholds come later or never.
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**', 'electron/**'],
      exclude: ['**/*.d.ts', 'electron/main.ts', 'electron/preload.cts'],
    },
  },
})
