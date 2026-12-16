/**
 * Shared multi-step task progress (portal + phone).
 *
 * Three layers of client state:
 * - Session: who is signed in / which org or task pass (each app's session store).
 * - Chrome: background inflight + one blocking wait (syncStore + this store's blocking tasks).
 * - Tasks: named multi-step work (this store). TanStack Query stays for cached reads.
 *
 * Module-level Zustand is safe here: Pages Router, no SSR writes — only handlers/effects call set.
 */
import { create } from 'zustand'

export type TaskKind =
  | 'job_open'
  | 'job_create'
  | 'upload'
  | 'share_finish'
  | 'inbox_sync'
  | 'evidence_send'
  | 'ota'
  | 'org_switch'
  | 'generic'

export interface Task {
  id: string
  kind: TaskKind
  title: string
  detail?: string
  /** Named phase for multi-step copy (e.g. sharing / checking / finishing). */
  phase?: string
  /** 0–100 when known; null/undefined means indeterminate. */
  percent?: number | null
  /** Full-screen wait until the next screen can show something. */
  blocking: boolean
  startedAt: number
}

export interface StartTaskInput {
  id: string
  kind: TaskKind
  title: string
  detail?: string
  phase?: string
  percent?: number | null
  blocking?: boolean
}

interface TaskState {
  tasks: Record<string, Task>
  startTask: (input: StartTaskInput) => void
  updateTask: (id: string, patch: Partial<Omit<Task, 'id' | 'startedAt'>>) => void
  endTask: (id: string) => void
  clearAll: () => void
}

export const useTaskStore = create<TaskState>((set, get) => ({
  tasks: {},
  startTask: (input) => {
    const startedAt = Date.now()
    set((state) => ({
      tasks: {
        ...state.tasks,
        [input.id]: {
          id: input.id,
          kind: input.kind,
          title: input.title,
          detail: input.detail,
          phase: input.phase,
          percent: input.percent ?? null,
          blocking: Boolean(input.blocking),
          startedAt,
        },
      },
    }))
  },
  updateTask: (id, patch) => {
    const current = get().tasks[id]
    if (!current) return
    set((state) => ({
      tasks: {
        ...state.tasks,
        [id]: { ...current, ...patch, id: current.id, startedAt: current.startedAt },
      },
    }))
  },
  endTask: (id) => {
    if (!get().tasks[id]) return
    set((state) => {
      const next = { ...state.tasks }
      delete next[id]
      return { tasks: next }
    })
  },
  clearAll: () => set({ tasks: {} }),
}))

/** Oldest blocking task, if any — drives the full-screen wait. */
export function selectBlockingTask(tasks: Record<string, Task>): Task | null {
  let chosen: Task | null = null
  for (const task of Object.values(tasks)) {
    if (!task.blocking) continue
    if (!chosen || task.startedAt < chosen.startedAt) chosen = task
  }
  return chosen
}

export function useBlockingTask(): Task | null {
  return useTaskStore((state) => selectBlockingTask(state.tasks))
}

/** True when any non-blocking task is still running (header bar / inline progress). */
export function useBackgroundBusyFromTasks(): boolean {
  return useTaskStore((state) => Object.values(state.tasks).some((task) => !task.blocking))
}

export function hasActiveTasks(): boolean {
  return Object.keys(useTaskStore.getState().tasks).length > 0
}

export function tasksByKind(kind: TaskKind): Task[] {
  return Object.values(useTaskStore.getState().tasks).filter((task) => task.kind === kind)
}

/** Imperative helpers for non-React call sites (api helpers, org task access). */
export const taskProgress = {
  start: (input: StartTaskInput) => useTaskStore.getState().startTask(input),
  update: (id: string, patch: Partial<Omit<Task, 'id' | 'startedAt'>>) =>
    useTaskStore.getState().updateTask(id, patch),
  end: (id: string) => useTaskStore.getState().endTask(id),
}
