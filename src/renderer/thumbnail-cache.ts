import type { ThumbnailBlob } from "./image"
import { createConcurrencyLimiter } from "../shared/limiter"
import { cloneWallpaperChoice, sameWallpaper, type WallpaperChoice } from "../shared/model"

export type CachedThumbnail = {
  url: string
  width: number
  height: number
}

export type ThumbnailLease = {
  value: CachedThumbnail | undefined
  ready: Promise<CachedThumbnail>
  release: () => void
}

export interface ThumbnailCache {
  acquire(choice: WallpaperChoice): ThumbnailLease
  peek(choice: WallpaperChoice): CachedThumbnail | undefined
  retain(choices: readonly WallpaperChoice[]): void
  dispose(): void
}

type Entry = {
  choice: WallpaperChoice
  controller: AbortController
  result: PromiseWithResolvers<CachedThumbnail>
  value: CachedThumbnail | undefined
  bytes: number
  users: number
}

type CacheStore = {
  entries: Map<string, Entry>
  retired: Set<Entry>
  idle: Set<Entry>
  idleBytes: number
  maxEntries: number
  maxBytes: number
}

export interface ThumbnailCacheOptions {
  maxEntries?: number
  maxBytes?: number
  concurrency?: number
  signal?: AbortSignal
}

function createCacheEntry(choice: WallpaperChoice): Entry {
  return {
    choice: cloneWallpaperChoice(choice),
    controller: new AbortController(),
    result: Promise.withResolvers<CachedThumbnail>(),
    value: undefined,
    bytes: 0,
    users: 0,
  }
}

function activateEntry(store: CacheStore, entry: Entry): void {
  if (store.idle.delete(entry)) {
    store.idleBytes -= entry.bytes
  }
}

function revokeEntry(store: CacheStore, entry: Entry): void {
  activateEntry(store, entry)
  if (entry.value) {
    URL.revokeObjectURL(entry.value.url)
  }
  entry.value = undefined
  store.retired.delete(entry)
}

function discardEntry(store: CacheStore, entry: Entry): void {
  if (entry.controller.signal.aborted) {
    return
  }
  if (store.entries.get(entry.choice.id) === entry) {
    store.entries.delete(entry.choice.id)
  }
  entry.controller.abort()
  entry.result.reject(entry.controller.signal.reason)
  if (entry.users > 0) {
    store.retired.add(entry)
  } else {
    revokeEntry(store, entry)
  }
}

function parkEntry(store: CacheStore, entry: Entry): void {
  if (entry.users > 0 || entry.controller.signal.aborted) {
    return
  }
  store.idle.add(entry)
  store.idleBytes += entry.bytes
  while (store.idle.size > store.maxEntries || store.idleBytes > store.maxBytes) {
    const oldest = store.idle.keys().next().value
    if (!oldest) {
      break
    }
    discardEntry(store, oldest)
  }
}

function createLease(store: CacheStore, entry: Entry): ThumbnailLease {
  let released = false
  return {
    value: entry.value,
    ready: entry.result.promise,
    release() {
      if (released) {
        return
      }
      released = true
      entry.users--
      if (entry.controller.signal.aborted && entry.users === 0) {
        revokeEntry(store, entry)
      } else {
        parkEntry(store, entry)
      }
    },
  }
}

function loadCacheEntry(options: {
  store: CacheStore
  entry: Entry
  limiter: ReturnType<typeof createConcurrencyLimiter>
  load: (choice: WallpaperChoice, signal: AbortSignal) => Promise<ThumbnailBlob>
  isDisposed: () => boolean
}): void {
  const { store, entry, limiter, load, isDisposed } = options
  void limiter
    .run((runSignal) => load(entry.choice, runSignal), entry.controller.signal)
    .then((thumbnail) => {
      if (entry.controller.signal.aborted || isDisposed()) {
        return
      }
      entry.value = { url: URL.createObjectURL(thumbnail.blob), width: thumbnail.width, height: thumbnail.height }
      activateEntry(store, entry)
      entry.bytes = thumbnail.blob.size
      entry.result.resolve(entry.value)
      parkEntry(store, entry)
    })
    .catch((error: unknown) => {
      entry.result.reject(error)
      discardEntry(store, entry)
    })
}

export function createThumbnailCache(
  load: (choice: WallpaperChoice, signal: AbortSignal) => Promise<ThumbnailBlob>,
  options: ThumbnailCacheOptions = {},
): ThumbnailCache {
  const limiter = createConcurrencyLimiter(options.concurrency ?? 2)
  const signal = options.signal
  const store: CacheStore = {
    entries: new Map<string, Entry>(),
    retired: new Set<Entry>(),
    idle: new Set<Entry>(),
    idleBytes: 0,
    maxEntries: options.maxEntries ?? 48,
    maxBytes: options.maxBytes ?? 8 * 1024 * 1024,
  }
  let disposed = false
  const isDisposed = () => disposed

  function acquire(choice: WallpaperChoice): ThumbnailLease {
    if (disposed) {
      throw new DOMException("Thumbnail cache is disposed.", "AbortError")
    }
    let entry = store.entries.get(choice.id)
    if (entry && !sameWallpaper(entry.choice, choice)) {
      discardEntry(store, entry)
      entry = undefined
    }
    if (!entry) {
      entry = createCacheEntry(choice)
      loadCacheEntry({ store, entry, limiter, load, isDisposed })
    }
    activateEntry(store, entry)
    entry.users++
    store.entries.set(choice.id, entry)
    return createLease(store, entry)
  }

  function dispose(): void {
    if (disposed) {
      return
    }
    disposed = true
    signal?.removeEventListener("abort", dispose)
    for (const entry of [...store.entries.values(), ...store.retired]) {
      discardEntry(store, entry)
      revokeEntry(store, entry)
    }
  }

  signal?.addEventListener("abort", dispose, { once: true })
  if (signal?.aborted) {
    dispose()
  }

  return {
    acquire,
    peek(choice: WallpaperChoice): CachedThumbnail | undefined {
      const entry = store.entries.get(choice.id)
      return entry && sameWallpaper(entry.choice, choice) ? entry.value : undefined
    },
    retain(choices: readonly WallpaperChoice[]): void {
      const available = new Map(choices.map((choice) => [choice.id, choice]))
      for (const entry of store.entries.values()) {
        if (!sameWallpaper(entry.choice, available.get(entry.choice.id))) {
          discardEntry(store, entry)
        }
      }
    },
    dispose,
  }
}
