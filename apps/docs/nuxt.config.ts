import { fileURLToPath } from 'node:url'
import { withoutSetup } from './highlight/cut'
import { outboxTheme } from './highlight/theme'

const lineEnd = fileURLToPath(new URL('mdc/twoslash-newline.config.ts', import.meta.url))

const siteUrl = process.env.NUXT_PUBLIC_SITE_URL ?? 'https://adonis-outbox.chronicstone.dev'
const base = process.env.NUXT_APP_BASE_URL ?? '/'
const theme = { dark: outboxTheme, default: outboxTheme, light: outboxTheme }

export default defineNuxtConfig({
  extends: ['docus'],
  app: {
    head: {
      htmlAttrs: { class: 'dark', lang: 'en' },
      link: [
        {
          as: 'font',
          crossorigin: '',
          href: `${base}fonts/HostGrotesk.ttf`,
          rel: 'preload',
          type: 'font/ttf',
        },
      ],
      meta: [
        { content: 'dark', name: 'color-scheme' },
        { content: '#121212', name: 'theme-color' },
      ],
    },
  },
  colorMode: { fallback: 'dark', preference: 'dark' },
  content: {
    build: {
      markdown: {
        highlight: {
          langs: ['ts', 'tsx', 'js', 'json', 'sh', 'bash', 'shell', 'sql', 'yaml', 'md', 'diff'],
          theme,
        },
      },
    },
  },
  hooks: {
    'content:file:afterParse': ({ content }) => {
      if (content.body) {
        withoutSetup(content.body)
      }
    },
    'mdc:configSources': (sources) => {
      // First, so that it runs before the transformer of Twoslash.
      sources.unshift(lineEnd)
    },
  },
  // A static site has no server to answer it.
  mcp: { enabled: false },
  mdc: {
    highlight: {
      langs: ['ts', 'tsx', 'js', 'json', 'sh', 'bash', 'shell', 'sql', 'yaml', 'md', 'diff'],
      theme,
    },
  },
  modules: ['nuxt-content-twoslash'],
  // Always emit into apps/docs/.output/public even when Vercel sets VERCEL=1.
  nitro: {
    preset: 'static',
  },
  routeRules: {
    '/getting-started': { redirect: { statusCode: 301, to: '/getting-started/introduction' } },
    '/getting-started/tasks-and-handlers': { redirect: { statusCode: 301, to: '/core/tasks' } },
    '/operations/api-reference': { redirect: { statusCode: 301, to: '/reference/api-and-cli' } },
  },
  site: { name: 'adonis-outbox', url: siteUrl },
  telemetry: false,
  twoslash: {
    compilerOptions: {
      emitDecoratorMetadata: true,
      experimentalDecorators: true,
      lib: ['lib.esnext.d.ts'],
      // ESNext modules, found as a bundler finds them.
      module: 99,
      moduleResolution: 100,
      strict: true,
      target: 99,
      types: ['node'],
    },
    // The examples are AdonisJS apps, not this site.
    includeNuxtTypes: false,
    // The build prints a type error and goes on. `twoslash:verify`, which `docs:build` runs first, fails.
    throws: true,
  },
  // The fonts are in public/, so a build needs no network for them.
  ui: { fonts: false },
})
