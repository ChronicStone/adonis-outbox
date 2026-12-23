import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite-plus'

const source = (file: string): string => fileURLToPath(new URL(`../${file}`, import.meta.url))

/**
 * The private packages this one contains, by their sources. The first match wins, and
 * `@adonis-outbox/core` also matches its subpaths.
 */
const internalPackages = {
  '@adonis-outbox/core/constants': source('core/src/constants.ts'),
  '@adonis-outbox/core': source('core/src/index.ts'),
  '@adonis-outbox/drizzle/types': source('drizzle/src/types.ts'),
  '@adonis-outbox/drizzle': source('drizzle/src/index.ts'),
  '@adonis-outbox/lucid': source('lucid/src/index.ts'),
}

export default defineConfig({
  test: {
    alias: internalPackages,
    include: ['tests/**/*.test.ts'],
  },
  pack: {
    alias: internalPackages,
    clean: true,
    deps: {
      // Fail the build when code or types from node_modules would be copied into the package.
      onlyBundle: [],
      // Fail it too when the build imports anything else, such as a private package.
      onlyImport: [
        '@adonisjs/core',
        '@opentelemetry/api',
        '@standard-schema/spec',
        'drizzle-orm',
        'knex',
        'pg',
      ],
    },
    // `stubsRoot` is the folder of `build/stubs/main.js`.
    copy: [{ from: 'stubs/**/*.stub', to: 'build/stubs', flatten: false }],
    dts: {
      compilerOptions: {
        // Without these, TypeScript reads the builds of the private packages, and starts a new program
        // for each of their source files until it runs out of memory.
        paths: Object.fromEntries(
          Object.entries(internalPackages).map(([name, file]) => [name, [file]]),
        ),
      },
    },
    // Each key is the path a subpath export of package.json reads in `build`.
    entry: {
      index: './src/index.ts',
      // The module itself, not a re-export of it: a browser bundle then loads one file, without imports.
      constants: internalPackages['@adonis-outbox/core/constants'],
      core: './src/core.ts',
      drizzle: './src/drizzle.ts',
      lucid: './src/lucid.ts',
      otel: './src/otel.ts',
      provider: './src/provider.ts',
      service: './src/service.ts',
      'commands/main': './src/commands/main.ts',
      'commands/make_task': './src/commands/make_task.ts',
      'commands/outbox_reclaim': './src/commands/outbox_reclaim.ts',
      'commands/outbox_run': './src/commands/outbox_run.ts',
      'commands/outbox_status': './src/commands/outbox_status.ts',
      'commands/outbox_switch_disable': './src/commands/outbox_switch_disable.ts',
      'commands/outbox_switch_enable': './src/commands/outbox_switch_enable.ts',
      'commands/outbox_switch_reset': './src/commands/outbox_switch_reset.ts',
      'commands/outbox_switches': './src/commands/outbox_switches.ts',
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
    // the `OutboxRegistry` that `index.d.ts` declares. The entry points also share the modules of the
    // private packages, so an `OutboxError` is the same class in all of them.
    root: './src',
    unbundle: true,
  },
})
