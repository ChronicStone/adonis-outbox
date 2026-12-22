import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  test: {
    alias: {
      '@adonis-outbox/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)),
    },
    include: ['tests/**/*.test.ts'],
  },
  pack: {
    clean: true,
    // Fail the build when code or types from node_modules would be copied into the package.
    deps: { onlyBundle: [] },
    dts: true,
    entry: ['./src/index.ts', './src/types.ts'],
    fixedExtension: false,
    format: 'esm',
    minify: 'dce-only',
    outDir: './build',
    sourcemap: false,
    target: 'esnext',
    treeshake: false,
  },
})
