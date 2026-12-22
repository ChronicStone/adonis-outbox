import { TASK_PROGRESS_PHASES, TASK_STATES } from './constants.js'
import type { OutboxTaskColumns, TaskProgress, TaskProgressPhase } from './types.js'

const PHASE_ACTIVITY: Record<TaskProgressPhase, number> = {
  [TASK_PROGRESS_PHASES.RUNNING]: 3,
  [TASK_PROGRESS_PHASES.QUEUED]: 2,
  [TASK_PROGRESS_PHASES.SCHEDULED]: 1,
  [TASK_PROGRESS_PHASES.WAITING]: 0,
}

/** What an open task is doing, or null once it is closed. */
export const taskProgress = (input: {
  task: Pick<OutboxTaskColumns, 'state' | 'runAt' | 'waitReason'>
  now: Date
}): TaskProgress | null => {
  const { task, now } = input

  if (task.state === TASK_STATES.RUNNING) {
    return { phase: TASK_PROGRESS_PHASES.RUNNING, at: null, reason: null }
  }

  if (task.state !== TASK_STATES.QUEUED) {
    return null
  }

  if (task.waitReason) {
    return { phase: TASK_PROGRESS_PHASES.WAITING, at: task.runAt, reason: task.waitReason }
  }

  return task.runAt > now
    ? { phase: TASK_PROGRESS_PHASES.SCHEDULED, at: task.runAt, reason: null }
    : { phase: TASK_PROGRESS_PHASES.QUEUED, at: null, reason: null }
}

/** The more active of two progresses. A tie keeps the current one. */
export const moreActiveProgress = (
  current: TaskProgress | undefined,
  next: TaskProgress,
): TaskProgress =>
  current && PHASE_ACTIVITY[current.phase] >= PHASE_ACTIVITY[next.phase] ? current : next
