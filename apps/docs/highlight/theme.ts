import type { ThemeRegistration } from 'shiki/core'

/** One sober palette for the docs and the landing page, tuned for #161616. */
const ink = {
  base: '#dcdcdc',
  comment: '#808080',
  keyword: '#b3a8ca',
  string: '#a9c09e',
  value: '#d9bd94',
  call: '#a3c0d4',
  type: '#c3d3dc',
  name: '#bdbdbd',
  mark: '#7d7d7d',
}

export const outboxTheme: ThemeRegistration = {
  name: 'outbox-dark',
  type: 'dark',
  fg: ink.base,
  bg: '#161616',
  colors: { 'editor.background': '#161616', 'editor.foreground': ink.base },
  tokenColors: [
    { settings: { foreground: ink.base, background: '#161616' } },
    {
      scope: ['comment', 'punctuation.definition.comment', 'string.quoted.docstring'],
      settings: { foreground: ink.comment },
    },
    {
      scope: [
        'keyword',
        'storage',
        'storage.type',
        'storage.modifier',
        'constant.language.import-export-all',
        'variable.language.this',
        'variable.language.super',
        'keyword.operator.new',
        'keyword.operator.expression',
        'punctuation.decorator',
      ],
      settings: { foreground: ink.keyword },
    },
    {
      scope: ['string', 'punctuation.definition.string', 'string.template', 'markup.inserted'],
      settings: { foreground: ink.string },
    },
    {
      scope: [
        'constant.numeric',
        'constant.language',
        'constant.character.escape',
        'constant.other.option',
        'support.type.builtin',
        'variable.parameter.option',
      ],
      settings: { foreground: ink.value },
    },
    {
      scope: [
        'entity.name.function',
        'entity.name.command',
        'support.function',
        'meta.function-call entity.name.function',
      ],
      settings: { foreground: ink.call },
    },
    {
      scope: [
        'entity.name.type',
        'entity.name.class',
        'entity.other.inherited-class',
        'support.type',
        'support.class',
        'entity.name.tag',
        'entity.name.namespace',
      ],
      settings: { foreground: ink.type },
    },
    {
      scope: [
        'meta.object-literal.key',
        'support.type.property-name',
        'variable.object.property',
        'entity.other.attribute-name',
        'string.unquoted.argument',
      ],
      settings: { foreground: ink.name },
    },
    {
      scope: [
        'punctuation',
        'meta.brace',
        'keyword.operator',
        'storage.type.function.arrow',
        'punctuation.definition.template-expression',
      ],
      settings: { foreground: ink.mark },
    },
    { scope: ['markup.deleted'], settings: { foreground: '#c9a0a0' } },
    { scope: ['markup.heading', 'markup.bold'], settings: { foreground: '#ffffff' } },
  ],
}
