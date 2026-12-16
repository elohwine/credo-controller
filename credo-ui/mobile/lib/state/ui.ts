/**
 * Phone UI chrome helpers. Blocking waits are shared tasks (`taskStore`);
 * `block` / `unblock` stay as the call-site API used across the app.
 */
import { useMemo } from 'react'
import { taskProgress, useBlockingTask, useTaskStore, type Task } from '../../../shared/state/taskStore'

export interface BlockingState {
  key: string
  title: string
  detail?: string
  startedAt: number
}

function taskToBlocking(task: Task | null): BlockingState | null {
  if (!task) return null
  return {
    key: task.id,
    title: task.title,
    detail: task.detail,
    startedAt: task.startedAt,
  }
}

function kindForKey(key: string): 'job_open' | 'org_switch' | 'generic' {
  if (key.startsWith('task-access:')) return 'job_open'
  if (key.startsWith('org-switch') || key.includes('switch')) return 'org_switch'
  return 'generic'
}

const block = (input: { key: string; title: string; detail?: string }) => {
  taskProgress.start({
    id: input.key,
    kind: kindForKey(input.key),
    title: input.title,
    detail: input.detail,
    blocking: true,
  })
}

const unblock = (key?: string) => {
  if (key) {
    taskProgress.end(key)
    return
  }
  const current = useTaskStore.getState().tasks
  const blockingNow = Object.values(current).find((t) => t.blocking)
  if (blockingNow) taskProgress.end(blockingNow.id)
}

type UiApi = {
  blocking: BlockingState | null
  block: typeof block
  unblock: typeof unblock
}

/**
 * Compatibility surface: same selectors as before, backed by the shared task store.
 */
export function useUiStore(): UiApi
export function useUiStore<T>(selector: (state: UiApi) => T): T
export function useUiStore<T>(selector?: (state: UiApi) => T): any {
  const blockingTask = useBlockingTask()
  const blocking = taskToBlocking(blockingTask)
  const api = useMemo<UiApi>(() => ({ blocking, block, unblock }), [blocking])
  return selector ? selector(api) : api
}

useUiStore.getState = (): UiApi => {
  const tasks = useTaskStore.getState().tasks
  const task = Object.values(tasks).find((t) => t.blocking) || null
  return {
    blocking: taskToBlocking(task),
    block,
    unblock,
  }
}
