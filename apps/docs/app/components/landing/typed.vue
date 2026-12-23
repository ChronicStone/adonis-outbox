<script setup lang="ts">
import { snippets } from '#build/snippets.mjs'

const VIEWS = [
  {
    file: 'start/tasks.ts',
    label: 'Define',
    name: 'define',
    notes: [
      {
        lines: [4, 5],
        text: 'Mix VineJS, Zod, or Valibot freely. Payloads validate before SQL runs, and types flow everywhere.',
        title: 'Standard Schema v1',
      },
      {
        lines: [3],
        text: 'Optional. With defineSwitches, every task names a switch or says switch: false, or it won’t compile.',
        title: 'Compile-time switches',
      },
      {
        lines: [6],
        text: 'Handlers load on first execution — keeping boot fast and circular imports out.',
        title: 'Lazy handlers',
      },
    ],
  },
  {
    file: 'app/tasks/invoice/send.ts',
    label: 'Handle',
    name: 'handle',
    notes: [
      {
        lines: [1, 3],
        text: 'Handlers resolve through the AdonisJS IoC container, so @inject() works out of the box.',
        title: 'AdonisJS DI built in',
      },
      {
        lines: [4, 6],
        text: 'task.payload arrives validated and fully typed. No casting, no glue code.',
        title: 'Typed from the registry',
      },
      {
        lines: [5],
        text: 'Call fence() before external writes — it throws if another worker took over.',
        title: 'Fence before side effects',
      },
    ],
  },
  {
    file: 'database/outbox_schema.ts',
    label: 'Extend',
    name: 'extend',
    notes: [
      {
        lines: [2, 3],
        text: 'Attach any Drizzle or Lucid column directly to the outbox task table.',
        title: 'Your own columns',
      },
      {
        lines: [3],
        text: 'Link tasks to your own tables with native Postgres foreign keys and indexes.',
        title: 'Real foreign keys',
      },
      {
        lines: [6, 7],
        text: 'Custom columns like accountId are inferred automatically wherever you call recordIn.',
        title: 'Typed on recordIn()',
      },
    ],
  },
] as const

const { active, step } = useTabs(
  VIEWS.map(({ name }) => name),
  'define',
)

const pinned = ref<number | null>(null)
const hovered = ref<number | null>(null)

const view = computed(() => VIEWS.find(({ name }) => name === active.value) ?? VIEWS[0])
const spotlight = computed(() => hovered.value ?? pinned.value)

const lit = computed(() =>
  spotlight.value === null ? [] : (view.value.notes[spotlight.value]?.lines ?? []),
)

watch(active, () => {
  pinned.value = null
  hovered.value = null
})
</script>

<template>
  <section class="section wrap" aria-labelledby="typed-title">
    <LandingHeading id="typed-title" eyebrow="Developer experience">
      <template #title>Define once. Typed&nbsp;everywhere.</template>
      Bring VineJS, Zod, or any Standard Schema validator. Payloads, switches, and custom columns
      stay typed from schema to handler.
    </LandingHeading>
    <div class="showcase" data-reveal>
      <div class="panel">
        <div class="bar">
          <div class="tabs" role="tablist" aria-label="Step" @keydown="step">
            <button
              v-for="{ label, name } in VIEWS"
              :id="`tab-${name}`"
              :key="name"
              type="button"
              role="tab"
              aria-controls="typed-code"
              :aria-selected="active === name"
              :tabindex="active === name ? 0 : -1"
              @click="active = name"
            >
              {{ label }}
            </button>
          </div>
          <span class="file">{{ view.file }}</span>
          <LandingCopyCode :code="snippets[view.name].code" />
        </div>
        <div id="typed-code" class="sheets" role="tabpanel" :aria-labelledby="`tab-${active}`">
          <LandingGlimpse
            v-for="{ name } in VIEWS"
            :key="name"
            :name="name"
            :lit="active === name ? lit : []"
            :class="{ off: active !== name }"
            :inert="active !== name"
          />
        </div>
      </div>
      <ul class="notes" @pointerleave="hovered = null">
        <li v-for="(note, index) in view.notes" :key="note.title">
          <button
            type="button"
            :aria-pressed="pinned === index"
            :class="{ on: spotlight === index }"
            @pointerenter="hovered = $event.pointerType === 'mouse' ? index : null"
            @click="pinned = pinned === index ? null : index"
          >
            <strong>{{ note.title }}</strong>
            <span>{{ note.text }}</span>
          </button>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.showcase {
  display: grid;
  grid-template-columns: minmax(0, 1.42fr) minmax(0, 1fr);
  gap: 24px;
  margin-top: 60px;
}

.bar {
  gap: 20px;
}

.file {
  margin-left: auto;
  font: 400 13px/1 var(--font-mono);
  color: var(--quiet);
}

.sheets {
  display: grid;
  align-items: start;
  flex: 1;
}

.sheets > * {
  grid-area: 1 / 1;
  min-width: 0;
  padding: 14px 24px 30px;
  transition: opacity 0.25s;
}

.sheets > .off {
  opacity: 0;
  pointer-events: none;
}

.notes {
  display: grid;
  grid-auto-rows: 1fr;
  padding: 0;
  list-style: none;
}

li {
  border-top: 1px solid var(--hair);
}

li:last-child {
  border-bottom: 1px solid var(--hair);
}

.notes button {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-height: 98px;
  padding: 16px 0;
  text-align: left;
}

/* The mark that ties a note to its lines. */
.notes button::before {
  content: '';
  position: absolute;
  left: 0;
  top: -1px;
  width: 100%;
  height: 1px;
  background: #fff;
  transform: scaleX(0);
  transform-origin: left;
  transition: transform 0.5s var(--ease);
}

.notes .on::before {
  transform: scaleX(1);
}

strong {
  font-size: 18px;
  font-weight: 500;
  letter-spacing: -0.02em;
  color: var(--text);
}

.notes span {
  font-size: 16px;
  line-height: 26px;
  color: var(--muted);
}

@media (max-width: 999px) {
  .showcase {
    grid-template-columns: minmax(0, 1fr);
    gap: 28px;
    margin-top: 40px;
  }

  .notes button {
    min-height: 86px;
    padding: 14px 0;
  }
}

@media (max-width: 520px) {
  .file {
    display: none;
  }

  .sheets > * {
    padding: 8px 18px 22px;
  }
}
</style>
