const description =
  'Record tasks and application data in one Postgres transaction, then run them with an AdonisJS 7 worker.'

export default defineAppConfig({
  docus: { colorMode: 'dark' },
  github: {
    branch: 'main',
    name: 'adonis-outbox',
    owner: 'ChronicStone',
    rootDir: 'apps/docs',
    url: 'https://github.com/ChronicStone/adonis-outbox',
  },
  header: { logo: { favicon: '/favicon.svg' }, title: 'adonis-outbox' },
  seo: { description, title: 'adonis-outbox', titleTemplate: '%s · adonis-outbox' },
  ui: {
    colors: { neutral: 'neutral', primary: 'neutral' },
    prose: {
      // Part of the sentence, not a box in it.
      code: { base: 'inline px-[0.36em] py-[0.12em] text-[0.875em] font-normal rounded-[5px]' },
      // A long line scrolls. Wrapped, it would lose the indentation of the code.
      pre: {
        slots: {
          base: 'px-5 py-4 text-[13.5px]/[22px] whitespace-pre wrap-normal',
          copy: 'top-[7px] end-[7px]',
          filename: 'min-w-0 font-mono text-[13px]/5 wrap-anywhere text-muted',
          header: 'gap-2 ps-5 pe-12 py-2.5',
        },
      },
    },
  },
})
