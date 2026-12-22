import { taskDone } from '../../src/index.js'

export const calls: string[] = []

export default class LazyHandler {
  async run() {
    calls.push('run')

    return taskDone()
  }

  async requeue() {
    calls.push('requeue')
  }

  async abandon() {
    calls.push('abandon')
  }
}
