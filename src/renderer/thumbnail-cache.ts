import { Effect, Semaphore } from "effect"
import type { ThumbnailBlob } from "./image"
import { sameWallpaper, type WallpaperChoice } from "../shared/model"

type Thumbnail = { url: string; width: number; height: number }
export type ThumbnailLease = { value?: Thumbnail; ready: Promise<Thumbnail>; release: () => void }
export type ThumbnailCache = ReturnType<typeof createThumbnailCache>

type Entry = {
  choice: WallpaperChoice
  controller: AbortController
  result: PromiseWithResolvers<Thumbnail>
  value?: Thumbnail
  bytes: number
  users: number
}

export function createThumbnailCache(
  load: (choice: WallpaperChoice, signal: AbortSignal) => Promise<ThumbnailBlob>,
  { maxEntries = 48, maxBytes = 8 * 1024 * 1024, concurrency = 2, signal }: {
    maxEntries?: number; maxBytes?: number; concurrency?: number; signal?: AbortSignal
  } = {},
) {
  const entries = new Map<string, Entry>()
  const retired = new Set<Entry>()
  const idle = new Set<Entry>()
  const permits = Semaphore.makeUnsafe(concurrency)
  let idleBytes = 0
  let disposed = false

  function activate(entry: Entry) {
    if (!idle.delete(entry)) return
    idleBytes -= entry.bytes
  }

  function revoke(entry: Entry) {
    activate(entry)
    if (entry.value) URL.revokeObjectURL(entry.value.url)
    entry.value = undefined
    retired.delete(entry)
  }

  function discard(entry: Entry) {
    if (entry.controller.signal.aborted) return
    if (entries.get(entry.choice.id) === entry) entries.delete(entry.choice.id)
    entry.controller.abort()
    entry.result.reject(entry.controller.signal.reason)
    if (entry.users) retired.add(entry)
    else revoke(entry)
  }

  function park(entry: Entry) {
    if (entry.users || entry.controller.signal.aborted) return
    idle.add(entry)
    idleBytes += entry.bytes
    while (idle.size > maxEntries || idleBytes > maxBytes) {
      const oldest = idle.keys().next().value
      if (!oldest) break
      discard(oldest)
    }
  }

  function loadEntry(entry: Entry) {
    void Effect.runPromise(permits.withPermit(Effect.tryPromise({
      try: (signal) => load(entry.choice, signal),
      catch: (error) => error,
    })), { signal: entry.controller.signal }).then((thumbnail) => {
      entry.controller.signal.throwIfAborted()
      entry.value = { url: URL.createObjectURL(thumbnail.blob), width: thumbnail.width, height: thumbnail.height }
      activate(entry)
      entry.bytes = thumbnail.blob.size
      entry.result.resolve(entry.value)
      park(entry)
    }).catch((error: unknown) => {
      entry.result.reject(error)
      discard(entry)
    })
  }

  function acquire(choice: WallpaperChoice): ThumbnailLease {
    if (disposed) throw new DOMException("Thumbnail cache is disposed.", "AbortError")
    let entry = entries.get(choice.id)
    if (entry && !sameWallpaper(entry.choice, choice)) {
      discard(entry)
      entry = undefined
    }
    if (!entry) {
      entry = { choice: { ...choice }, controller: new AbortController(), result: Promise.withResolvers<Thumbnail>(), users: 0, bytes: 0 }
      loadEntry(entry)
    }
    const current = entry
    activate(current)
    current.users++
    entries.set(choice.id, current)
    let released = false
    return {
      value: current.value,
      ready: current.result.promise,
      release() {
        if (released) return
        released = true
        current.users--
        if (current.controller.signal.aborted && !current.users) revoke(current)
        else park(current)
      },
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    signal?.removeEventListener("abort", dispose)
    for (const entry of [...entries.values(), ...retired]) {
      discard(entry)
      revoke(entry)
    }
  }
  signal?.addEventListener("abort", dispose, { once: true })
  if (signal?.aborted) dispose()

  return {
    acquire,
    peek(choice: WallpaperChoice) {
      const entry = entries.get(choice.id)
      return entry && sameWallpaper(entry.choice, choice) ? entry.value : undefined
    },
    retain(choices: readonly WallpaperChoice[]) {
      const available = new Map(choices.map((choice) => [choice.id, choice]))
      for (const entry of entries.values()) {
        if (!sameWallpaper(entry.choice, available.get(entry.choice.id))) discard(entry)
      }
    },
    dispose,
  }
}
