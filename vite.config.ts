import antiSlop from 'ultracite/oxlint/anti-slop'
import core from 'ultracite/oxlint/core'
import vitest from 'ultracite/oxlint/vitest'
import { defineConfig } from 'vite-plus'

const ignorePatterns = [
  '.claude/**',
  'build/**',
  'coverage/**',
  'node_modules/**',
  'packages/*/build/**',
  'packages/*/coverage/**',
  'packages/*/stubs/**',
  'rfcs/**',
]

export default defineConfig({
  lint: {
    extends: [core, vitest, antiSlop],
    env: {
      builtin: true,
      node: true,
    },
    ignorePatterns,
    options: {
      denyWarnings: true,
      typeAware: false,
      typeCheck: false,
    },
    rules: {
      // AdonisJS v7 uses snake_case filenames (define_config.ts, outbox_run.ts) alongside kebab-case
      'unicorn/filename-case': ['error', { cases: { kebabCase: true, snakeCase: true } }],
      // AdonisJS @inject() constructors rely on parameter properties
      'typescript/parameter-properties': 'off',
      // Library generic boundaries (Standard Schema, adapter tx, handler DI) legitimately use `any`
      'typescript/no-explicit-any': 'off',
      // Worker polling, batch insertion, and reconciliation loops intentionally await sequentially
      'no-await-in-loop': 'off',
      // Low-level socket/timer/wakeup coordination uses `new Promise`
      'promise/avoid-new': 'off',
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
    overrides: [
      {
        files: [
          'packages/*/src/index.ts',
          'packages/adonis/src/{core,drizzle,lucid,otel}.ts',
          'packages/adonis/src/commands/main.ts',
        ],
        rules: {
          'oxc/no-barrel-file': 'off',
        },
      },
      {
        files: ['**/*.test.ts', '**/tests/**/*.ts'],
        plugins: ['vitest'],
        rules: {
          'anti-slop/no-object-parameters': 'off',
          'anti-slop/no-unknown-parameters': 'off',
          'anti-slop/no-unknown-returns': 'off',
          'anti-slop/no-unsafe-dictionary-type': 'off',
          'anti-slop/require-safety-comment-for-type-assertion': 'off',
          'class-methods-use-this': 'off',
          'max-classes-per-file': 'off',
          'no-console': 'off',
          'require-await': 'off',
          'vitest/consistent-test-it': 'off',
          'vitest/max-expects': 'off',
          'vitest/prefer-called-exactly-once-with': 'off',
          'vitest/prefer-expect-resolves': 'off',
          'vitest/require-top-level-describe': 'off',
        },
      },
      {
        // Small AdonisJS apps behind the code of the docs: their handlers only have to type-check
        files: ['apps/docs/examples/**/*.ts'],
        rules: {
          'class-methods-use-this': 'off',
          'require-await': 'off',
          'typescript/no-empty-interface': 'off',
          'typescript/no-empty-object-type': 'off',
        },
      },
      {
        files: ['tools/**/*.mjs', 'tools/**/*.ts'],
        rules: {
          'no-console': 'off',
        },
      },
    ],
  },
  fmt: {
    semi: false,
    singleQuote: true,
    printWidth: 100,
    ignorePatterns,
  },
  staged: {
    '*.{js,cjs,mjs,ts,cts,mts,json,md,yml,yaml}': 'vp fmt --no-error-on-unmatched-pattern',
    '*.{js,cjs,mjs,ts,cts,mts}': 'vp lint --fix',
  },
})
