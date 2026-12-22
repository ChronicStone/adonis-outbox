import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite-plus'

export default defineConfig({
  test: {
    // The first match wins, and `@adonis-outbox/core` also matches its subpaths.
    alias: {
      '@adonis-outbox/core/constants': fileURLToPath(
        new URL('../core/src/constants.ts', import.meta.url),
      ),
      '@adonis-outbox/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)),
      '@adonis-outbox/drizzle/types': fileURLToPath(
        new URL('../drizzle/src/types.ts', import.meta.url),
      ),
      '@adonis-outbox/drizzle': fileURLToPath(new URL('../drizzle/src/index.ts', import.meta.url)),
      '@adonis-outbox/lucid': fileURLToPath(new URL('../lucid/src/index.ts', import.meta.url)),
    },
    include: ['tests/**/*.test.ts'],
  },
  pack: {
    clean: true,
    // Fail the build when code or types from node_modules would be copied into the package.
    deps: { onlyBundle: [] },
    // `stubsRoot` is the folder of `build/stubs/main.js`.
    copy: [{ from: 'stubs/**/*.stub', to: 'build/stubs', flatten: false }],
    dts: true,
    // Each key is the path a subpath export of package.json reads in `build`.
    entry: {
      index: './src/index.ts',
      constants: './src/constants.ts',
      core: './src/core.ts',
      drizzle: './src/drizzle.ts',
      lucid: './src/lucid.ts',
      types: './src/types.ts',
      otel: './src/otel.ts',
      'providers/outbox_provider': './src/providers/outbox_provider.ts',
      'services/main': './src/services/main.ts',
      'commands/main': './src/commands/main.ts',
      'commands/make_task': './src/commands/make_task.ts',
      'commands/outbox_reclaim': './src/commands/outbox_reclaim.ts',
      'commands/outbox_run': './src/commands/outbox_run.ts',
      'commands/outbox_status': './src/commands/outbox_status.ts',
      'stubs/main': './stubs/main.ts',
    },
    fixedExtension: false,
    format: 'esm',
    minify: 'dce-only',
    outDir: './build',
    sourcemap: false,
    target: 'esnext',
    treeshake: false,
    // One file per module: `stubs/main.js` finds the stubs beside itself, and applications augment
    // the `OutboxRegistry` that `types.d.ts` declares.
    root: './src',
    unbundle: true,
  },
})
