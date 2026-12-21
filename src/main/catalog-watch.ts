import { watch, type FSWatcher } from "node:fs"
import { realpath, stat } from "node:fs/promises"
import path from "node:path"

type Monitor = { directory: string; watcher: FSWatcher }
export interface FolderWatcherOptions {
  signal: AbortSignal
  debounceMs?: number
  onChange: () => void
  onError: (message: string) => void
}
export interface FolderWatchResult { root: string | undefined; missingFolder: boolean; error: string }
export interface FolderWatcher {
  ensureWatching(): Promise<FolderWatchResult>
  dispose(): void
}

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error["code"] === "ENOENT"
}
function isAncestorOrSame(candidate: string, target: string): boolean {
  const relative = path.relative(candidate, target)
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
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
function ancestorTargets(folder: string, resolved: string): Set<string> {
  const targets = new Set<string>()
  for (const base of [folder, resolved]) {
    targets.add(base)
    const parent = path.dirname(base)
    if (parent !== path.dirname(parent)) {
      targets.add(parent)
    }
  }
  return targets
}

class Watcher implements FolderWatcher {
  private readonly parents = new Map<string, Monitor>()
  private root: Monitor | undefined
  private resolved: string | undefined
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly folder: string, private readonly options: FolderWatcherOptions) {}

  private failure(error: unknown): string {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    return `${this.folder}: ${detail}`
  }
  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
    }
    this.timer = undefined
  }
  private closeRoot(): void {
    this.root?.watcher.close()
    this.root = undefined
  }
  private schedule(): void {
    if (this.options.signal.aborted) {
      return
    }
    const delay = this.options.debounceMs ?? 25
    if (delay <= 0) {
      this.options.onChange()
      return
    }
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (!this.options.signal.aborted) {
        this.options.onChange()
      }
    }, delay)
  }
  private observe(watcher: FSWatcher, remove: () => void): void {
    watcher.on("error", (error) => {
      watcher.close()
      remove()
      this.options.onError(this.failure(error))
    })
  }
  private async ensureParent(target: string): Promise<void> {
    const directory = await findExistingAncestor(target)
    if (this.options.signal.aborted || this.parents.get(target)?.directory === directory) {
      return
    }
    this.parents.get(target)?.watcher.close()
    const watcher = watch(directory, { signal: this.options.signal }, (event, filename) => {
      const renamedSelf = event === "rename" && filename === path.basename(directory)
      const changed = filename === null || renamedSelf ? target : path.resolve(directory, filename)
      if (!isAncestorOrSame(changed, target)) {
        return
      }
      this.closeRoot()
      this.clearTimer()
      this.options.onChange()
    })
    this.parents.set(target, { directory, watcher })
    this.observe(watcher, () => {
      if (this.parents.get(target)?.watcher === watcher) {
        this.parents.delete(target)
      }
    })
  }
  private attachRoot(directory: string): void {
    if (this.options.signal.aborted || this.root?.directory === directory) {
      return
    }
    this.closeRoot()
    const watcher = watch(directory, { recursive: true, signal: this.options.signal }, () => {
      this.schedule()
    })
    this.root = { directory, watcher }
    this.observe(watcher, () => {
      if (this.root?.watcher === watcher) {
        this.root = undefined
      }
    })
  }
  async ensureWatching(): Promise<FolderWatchResult> {
    if (!this.folder) {
      return { root: undefined, missingFolder: false, error: "" }
    }
    let root: string | undefined
    let failure: unknown
    try {
      root = await realpath(this.folder)
      this.resolved = root
    } catch (error) {
      failure = error
    }
    try {
      const targets = ancestorTargets(this.folder, this.resolved ?? this.folder)
      this.pruneParents(targets)
      for (const target of targets) {
        await this.ensureParent(target)
      }
      if (failure !== undefined) {
        this.closeRoot()
        return { root: undefined, missingFolder: isEnoent(failure), error: this.failure(failure) }
      }
      if (root) {
        this.attachRoot(root)
      }
      return { root, missingFolder: false, error: "" }
    } catch (error) {
      return { root, missingFolder: isEnoent(error), error: this.failure(error) }
    }
  }
  private pruneParents(targets: ReadonlySet<string>): void {
    for (const [target, monitor] of this.parents) {
      if (!targets.has(target)) {
        monitor.watcher.close()
        this.parents.delete(target)
      }
    }
  }
  dispose(): void {
    this.clearTimer()
    this.closeRoot()
    for (const monitor of this.parents.values()) {
      monitor.watcher.close()
    }
    this.parents.clear()
  }
}

export function createFolderWatcher(folder: string, options: FolderWatcherOptions): FolderWatcher {
  return new Watcher(folder, options)
}
