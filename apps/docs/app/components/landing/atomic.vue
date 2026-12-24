<script setup lang="ts">
import { snippets } from '#build/snippets.mjs'

type Ending = 'commit' | 'rollback'

const PENDING_MS = 650

const ORMS = [
  { label: 'Drizzle', name: 'drizzle' },
  { label: 'Lucid', name: 'lucid' },
] as const

const { active: orm, step } = useTabs(
  ORMS.map(({ name }) => name),
  'drizzle',
)

const ending = ref<Ending>('commit')
const state = ref<Ending | 'open'>('commit')
let pending: ReturnType<typeof setTimeout> | undefined

const written = computed(
  () =>
    ({ commit: '2 rows written', open: '2 rows pending', rollback: '0 rows written' })[state.value],
)

const end = (how: Ending) => {
  ending.value = how
  state.value = 'open'
  clearTimeout(pending)
  pending = setTimeout(() => {
    state.value = how
  }, PENDING_MS)
}

onBeforeUnmount(() => clearTimeout(pending))
</script>

<template>
  <section class="atomic section wrap" aria-labelledby="atomic-title">
    <LandingHeading id="atomic-title" eyebrow="Transactional outbox">
      <template #title>One call inside your&nbsp;transaction.</template>
      Pass the same transaction to both writes. Commit to save the invoice and its email task
      together, or roll back to discard both.
    </LandingHeading>
    <div class="pair" data-reveal>
      <div class="panel">
        <div class="bar">
          <div class="tabs" role="tablist" aria-label="ORM" @keydown="step">
            <button
              v-for="{ label, name } in ORMS"
              :id="`tab-${name}`"
              :key="name"
              type="button"
              role="tab"
              aria-controls="record-code"
              :aria-selected="orm === name"
              :tabindex="orm === name ? 0 : -1"
              @click="orm = name"
            >
              {{ label }}
            </button>
          </div>
          <LandingCopyCode :code="snippets[orm === 'lucid' ? 'lucid' : 'drizzle'].code" />
        </div>
        <div id="record-code" class="sheets" role="tabpanel" :aria-labelledby="`tab-${orm}`">
          <LandingGlimpse
            v-for="{ name } in ORMS"
            :key="name"
            :name="name"
            :class="{ off: orm !== name }"
            :inert="orm !== name"
          />
        </div>
      </div>
      <div class="panel table" :data-state="state">
        <div class="bar">
          <span>BEGIN</span>
          <span class="rule" aria-hidden="true"><i /></span>
          <span class="end">{{ ending.toUpperCase() }}</span>
        </div>
        <div class="rows">
          <div class="slot" data-table="invoices">
            <div class="row a"><small>invoices</small><b>INV-2041</b><span>1,280.00 EUR</span></div>
          </div>
          <div class="slot" data-table="outbox_task">
            <div class="row b">
              <svg viewBox="0 0 300 12" aria-hidden="true">
                <path
                  d="M43 12.500 37 1.500Q36 0 38 0h38q2 0 1 1.500L71 12.500zM136 12.500 130 1.500Q129 0 131 0h38q2 0 1 1.500L164 12.500zM229 12.500 223 1.500Q222 0 224 0h38q2 0 1 1.500L257 12.500z"
                />
              </svg>
              <small>outbox_task</small><b>invoice.send</b><span>QUEUED</span>
            </div>
          </div>
        </div>
        <div class="foot">
          <span aria-live="polite">{{ written }}</span>
          <div class="seg" role="group" aria-label="End the transaction with">
            <button type="button" :aria-pressed="ending === 'commit'" @click="end('commit')">
              Commit
            </button>
            <button type="button" :aria-pressed="ending === 'rollback'" @click="end('rollback')">
              Rollback
            </button>
          </div>
        </div>
      </div>
    </div>
    <p class="note" data-reveal>
      If you pass the database client instead of a transaction, TypeScript flags the call and
      <code>recordIn</code> rejects it before running SQL.
    </p>
  </section>
</template>

<style scoped>
.pair {
  display: grid;
  grid-template-columns: minmax(0, 1.42fr) minmax(0, 1fr);
  gap: 24px;
  margin-top: 60px;
}

.sheets {
  display: grid;
  margin: auto 0;
}

.sheets > * {
  grid-area: 1 / 1;
  min-width: 0;
  padding: 12px 24px 28px;
  transition: opacity 0.25s;
}

.sheets > .off {
  opacity: 0;
  pointer-events: none;
}

.table .bar {
  gap: 16px;
  font: 400 13px/1 var(--font-mono);
  letter-spacing: 0.03em;
  color: var(--quiet);
}

.rule {
  flex: 1;
  height: 1px;
  background: var(--hair-2);
  position: relative;
}

.rule i {
  position: absolute;
  inset: 0;
  background: #fff;
  transform-origin: left;
  transition:
    transform 0.7s var(--ease),
    opacity 0.4s;
}

.end {
  min-width: 8ch;
  text-align: right;
  color: #fff;
  transition: color 0.3s;
}

.rows {
  flex: 1;
  display: grid;
  grid-template-rows: 1fr 1fr;
  padding: 8px 24px 20px;
  min-height: 236px;
}

.slot {
  position: relative;
}

.slot::before {
  content: '';
  position: absolute;
  inset: 0;
  border: 1px dashed rgba(255, 255, 255, 0.13);
  border-radius: 8px;
}

.slot:first-child::before {
  border-radius: 8px 8px 0 0;
  border-bottom: 0;
}

.slot:last-child::before {
  border-radius: 0 0 8px 8px;
}

.slot::after {
  content: attr(data-table) '\a no row';
  white-space: pre;
  position: absolute;
  left: 20px;
  top: 50%;
  transform: translateY(-50%);
  font-size: 13.5px;
  line-height: 22px;
  color: var(--quiet);
  opacity: 0;
  transition: opacity 0.4s;
}

.row {
  position: relative;
  z-index: 1;
  height: 100%;
  display: grid;
  grid-template-columns: 1fr auto;
  align-content: center;
  align-items: baseline;
  padding: 0 20px;
  transition:
    transform 0.6s var(--ease),
    opacity 0.45s;
}

.row.a {
  background: #2b2b2b;
  border-radius: 8px 8px 0 0;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.07);
  padding-bottom: 6px;
}

.row.b {
  z-index: 2;
  background: #f3f3f3;
  color: var(--ink);
  border-radius: 0 0 8px 8px;
}

.row.b svg {
  position: absolute;
  left: 0;
  bottom: calc(100% - 0.5px);
  width: 100%;
  max-width: none;
  fill: #f3f3f3;
}

.row small {
  grid-column: 1 / -1;
  font-size: 13.5px;
  line-height: 20px;
  color: #9d9d9d;
}

.row b {
  font-weight: 500;
  font-size: 22px;
  line-height: 30px;
  letter-spacing: -0.03em;
}

.row span {
  font: 400 13px/20px var(--font-mono);
  color: #9d9d9d;
}

.row.b small,
.row.b span {
  color: #666;
}

.foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0 24px 22px;
  font-size: 15px;
  color: var(--muted);
}

/* open: written, not yet settled. rollback: both leave together. */
.table[data-state='open'] .rule i {
  transform: scaleX(0);
  transition: none;
}

.table[data-state='open'] .end {
  color: transparent;
}

.table[data-state='open'] .row {
  opacity: 0.55;
}

.table[data-state='open'] .row.a {
  transform: translateY(-5px);
}

.table[data-state='open'] .row.b {
  transform: translateY(8px);
}

.table[data-state='rollback'] .rule i {
  opacity: 0.35;
}

.table[data-state='rollback'] .end {
  color: var(--muted);
}

.table[data-state='rollback'] .row {
  opacity: 0;
  transform: translateY(6px);
}

.table[data-state='rollback'] .slot::after {
  opacity: 1;
  transition-delay: 0.25s;
}

.landing .note {
  margin-top: 28px;
  font-size: 15px;
  line-height: 25px;
  color: var(--quiet);
  text-wrap: pretty;
}

.note code {
  font-size: 13.5px;
  color: #cfcfcf;
}

@media (max-width: 999px) {
  .pair {
    grid-template-columns: minmax(0, 1fr);
    margin-top: 40px;
    gap: 16px;
  }
}

@media (max-width: 520px) {
  .foot,
  .rows {
    padding-inline: 18px;
  }

  .sheets > * {
    padding: 8px 18px 22px;
  }
}
</style>
