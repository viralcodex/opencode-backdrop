import { watch, type FSWatcher } from "node:fs"
import { realpath, stat } from "node:fs/promises"
import path from "node:path"
import { Schema } from "effect"

const isEnoent = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }))

const DEFAULT_WATCH_DEBOUNCE_MS = 25

type ParentMonitor = {
  directory: string
  watcher: FSWatcher
}

type RootMonitor = {
  root: string
  watcher: FSWatcher
}

export interface FolderWatcherOptions {
  signal: AbortSignal
  debounceMs?: number
  onChange: () => void
  onError: (message: string) => void
}

export interface FolderWatchResult {
  root: string | undefined
  missingFolder: boolean
  error: string
}

export interface FolderWatcher {
  ensureWatching(): Promise<FolderWatchResult>
  dispose(): void
}

function isAncestorOrSame(candidate: string, target: string): boolean {
  const relative = path.relative(candidate, target)
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

function formatWatchFailure(folder: string, error: unknown): string {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  return `${folder}: ${detail}`
}

async function findExistingAncestor(target: string): Promise<string> {
  let directory = path.dirname(target)
  for (;;) {
    try {
      await stat(directory)
      return directory
    } catch (error) {
      const parent = path.dirname(directory)
      if (!isEnoent(error) || directory === parent) {
        throw error
      }
      directory = parent
    }
  }
}

function createDebouncer(signal: AbortSignal, debounceMs: number, callback: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined

  function clear(): void {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  function schedule(): void {
    if (signal.aborted) {
      return
    }
    if (debounceMs <= 0) {
      callback()
      return
    }
    clear()
    timer = setTimeout(() => {
      timer = undefined
      if (!signal.aborted) {
        callback()
      }
    }, debounceMs)
  }

  return { clear, schedule }
}

function pruneParents(parents: Map<string, ParentMonitor>, targets: ReadonlySet<string>): void {
  for (const [target, monitor] of parents) {
    if (!targets.has(target)) {
      monitor.watcher.close()
      parents.delete(target)
    }
  }
}

async function ensureParentWatcher(options: {
  folder: string
  target: string
  parents: Map<string, ParentMonitor>
  signal: AbortSignal
  onTargetEvent: () => void
  onError: (message: string) => void
}): Promise<void> {
  const { folder, target, parents, signal, onTargetEvent, onError } = options
  const directory = await findExistingAncestor(target)
  if (signal.aborted) {
    return
  }
  const previous = parents.get(target)
  if (previous?.directory === directory) {
    return
  }
  previous?.watcher.close()
  const monitor = watch(directory, { signal }, (_event, filename) => {
    const changedPath = filename === null ? target : path.resolve(directory, filename)
    if (isAncestorOrSame(changedPath, target)) {
      onTargetEvent()
    }
  })
  parents.set(target, { directory, watcher: monitor })
  monitor.on("error", (error) => {
    monitor.close()
    if (parents.get(target)?.watcher === monitor) {
      parents.delete(target)
    }
    onError(formatWatchFailure(folder, error))
  })
}

async function resolveRealpathSafe(folder: string): Promise<{ root?: string; failure?: unknown }> {
  try {
    return { root: await realpath(folder) }
  } catch (failure) {
    return { failure }
  }
}

export function createFolderWatcher(folder: string, options: FolderWatcherOptions): FolderWatcher {
  const debouncer = createDebouncer(options.signal, options.debounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS, options.onChange)
  const parents = new Map<string, ParentMonitor>()
  let rootMonitor: RootMonitor | undefined
  let resolvedFolder: string | undefined

  function closeRootWatcher(): void {
    rootMonitor?.watcher.close()
    rootMonitor = undefined
  }

  function attachRootWatcher(root: string): void {
    if (options.signal.aborted || rootMonitor?.root === root) {
      return
    }
    closeRootWatcher()
    const monitor = watch(root, { recursive: true, signal: options.signal }, () => {
      debouncer.schedule()
    })
    rootMonitor = { root, watcher: monitor }
    monitor.on("error", (error) => {
      monitor.close()
      if (rootMonitor?.watcher === monitor) {
        rootMonitor = undefined
      }
      options.onError(formatWatchFailure(folder, error))
    })
  }

  const onParentTargetEvent = () => {
    closeRootWatcher()
    debouncer.clear()
    options.onChange()
  }

  return {
    async ensureWatching(): Promise<FolderWatchResult> {
      if (!folder) {
        return { root: undefined, missingFolder: false, error: "" }
      }
      const { root, failure } = await resolveRealpathSafe(folder)
      if (root) {
        resolvedFolder = root
      }
      try {
        const targets = new Set<string>(resolvedFolder ? [folder, resolvedFolder] : [folder])
        pruneParents(parents, targets)
        for (const target of targets) {
          await ensureParentWatcher({
            folder,
            target,
            parents,
            signal: options.signal,
            onTargetEvent: onParentTargetEvent,
            onError: options.onError,
          })
        }
        if (failure !== undefined) {
          closeRootWatcher()
          return { root: undefined, missingFolder: isEnoent(failure), error: formatWatchFailure(folder, failure) }
        }
        if (root) {
          attachRootWatcher(root)
        }
        return { root, missingFolder: false, error: "" }
      } catch (error) {
        return { root, missingFolder: isEnoent(error), error: formatWatchFailure(folder, error) }
      }
    },
    dispose(): void {
      debouncer.clear()
      closeRootWatcher()
      for (const monitor of parents.values()) {
        monitor.watcher.close()
      }
      parents.clear()
    },
  }
}
