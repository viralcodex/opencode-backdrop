import { open, realpath, type FileHandle } from "node:fs/promises"
import path from "node:path"
import { homedir } from "node:os"
import { Schema } from "effect"
import type { Catalog, ImageRequest, Wallpaper } from "../shared/contract"
import {
  fileStamp,
  requireFileSize,
  scanWallpaperFolder,
  type CachedWallpaperEntry,
  type ScanLimits,
} from "./catalog-scan"
import { createFolderWatcher } from "./catalog-watch"
import { createConcurrencyLimiter } from "../shared/limiter"
import { mediaTypeForPath } from "../shared/media-types"
import { abortReason, WallpaperError } from "../shared/wallpaper-error"

export type OpenedWallpaperMedia = {
  file: FileHandle
  size: number
  type: string
  version: string
}

export interface CatalogOptions {
  limits?: ScanLimits
}

export interface WallpaperCatalog {
  state(): typeof Catalog.spec.state.Type
  refresh(): Promise<boolean>
  read(request: typeof ImageRequest.Type, signal?: AbortSignal): Promise<string>
  openMedia(request: typeof ImageRequest.Type, signal?: AbortSignal): Promise<OpenedWallpaperMedia>
  dispose(): void
}

const ConfiguredFolder = Schema.optional(
  Schema.Union([
    Schema.NonEmptyString,
    Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1)),
  ]),
)

export function wallpaperFolder(options: unknown): string {
  const configured = Schema.decodeUnknownSync(ConfiguredFolder)(options)
  let folder = ""
  if (typeof configured === "string") {
    folder = configured
  } else if (configured !== undefined) {
    folder = configured[0] ?? ""
  }
  if (!folder) {
    return ""
  }
  if (!path.isAbsolute(folder)) {
    throw new WallpaperError("folders.invalidPath")
  }
  return path.resolve(folder)
}

export function wallpaperFolderLabel(folder: string, home = homedir()): string {
  if (!folder) {
    return ""
  }
  const relative = path.relative(home, folder)
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return folder
  }
  return relative ? `~${path.sep}${relative}` : "~"
}

function sameImageList(left: readonly (typeof Wallpaper.Type)[], right: readonly (typeof Wallpaper.Type)[]): boolean {
  return left.length === right.length && left.every((image, index) => image === right[index])
}

function mergeErrorLines(watchError: string, folderError: string, fileErrors: readonly string[]): string {
  const unique = new Set<string>()
  if (watchError) {
    unique.add(watchError)
  }
  if (folderError) {
    unique.add(folderError)
  }
  for (const error of fileErrors) {
    if (error) {
      unique.add(error)
    }
  }
  return [...unique].sort().join("\n")
}

async function readHandleBytes(file: FileHandle, expectedSize: number, signal: AbortSignal): Promise<Buffer> {
  const buffer = Buffer.alloc(expectedSize + 1)
  let totalBytes = 0
  while (totalBytes < buffer.length) {
    signal.throwIfAborted()
    const { bytesRead } = await file.read(buffer, totalBytes, buffer.length - totalBytes, null)
    if (bytesRead === 0) {
      break
    }
    totalBytes += bytesRead
  }
  return buffer.subarray(0, totalBytes)
}

async function readCachedImage(
  entry: CachedWallpaperEntry | undefined,
  request: typeof ImageRequest.Type,
  signal: AbortSignal,
): Promise<string> {
  if (!entry || entry.image.version !== request.version) {
    throw new WallpaperError("image.missing")
  }
  if (entry.image.kind) {
    throw new WallpaperError("image.useMediaUrl")
  }
  const mimeType = mediaTypeForPath(entry.file)
  if (!mimeType) {
    throw new WallpaperError("image.typeError")
  }
  const file = await open(entry.file, "r")
  try {
    signal.throwIfAborted()
    const before = await file.stat()
    requireFileSize(before.size, mimeType)
    if (fileStamp(before) !== request.version) {
      throw new WallpaperError("image.changed")
    }
    const bytes = await readHandleBytes(file, before.size, signal)
    requireFileSize(bytes.length, mimeType)
    if (fileStamp(await file.stat()) !== request.version) {
      throw new WallpaperError("image.changed")
    }
    return `data:${mimeType};base64,${bytes.toString("base64")}`
  } finally {
    await file.close()
  }
}

function resolveMediaEntry(
  entry: CachedWallpaperEntry | undefined,
  request: typeof ImageRequest.Type,
): { filePath: string; mimeType: string } {
  if (!entry?.image.kind || entry.image.version !== request.version) {
    throw new WallpaperError("image.missing")
  }
  const mimeType = mediaTypeForPath(entry.file)
  if (!mimeType) {
    throw new WallpaperError("image.typeError")
  }
  return { filePath: entry.file, mimeType }
}

async function openCachedMedia(
  entry: CachedWallpaperEntry | undefined,
  request: typeof ImageRequest.Type,
  signal: AbortSignal,
): Promise<OpenedWallpaperMedia> {
  const isAborted = () => signal.aborted
  if (isAborted()) {
    throw abortReason(signal)
  }
  const { filePath, mimeType } = resolveMediaEntry(entry, request)
  const file = await open(filePath, "r")
  try {
    if (isAborted()) {
      throw abortReason(signal)
    }
    const info = await file.stat()
    if (isAborted()) {
      throw abortReason(signal)
    }
    requireFileSize(info.size, mimeType)
    if (!info.isFile() || fileStamp(info) !== request.version) {
      throw new WallpaperError("image.changed")
    }
    return { file, size: info.size, type: mimeType, version: request.version }
  } catch (error) {
    await file.close()
    throw error
  }
}

function buildCatalogState(
  folder: string,
  ready: boolean,
  images: readonly (typeof Wallpaper.Type)[],
  errors: { watchError: string; folderError: string; fileErrors: readonly string[] },
): typeof Catalog.spec.state.Type {
  const error = mergeErrorLines(errors.watchError, errors.folderError, errors.fileErrors)
  const currentFolderError = errors.folderError || errors.watchError || undefined
  return {
    folder,
    ready,
    images,
    error,
    ...(currentFolderError ? { folderError: currentFolderError } : {}),
  }
}

function hasStateChanged(
  previous: typeof Catalog.spec.state.Type,
  next: typeof Catalog.spec.state.Type,
): boolean {
  return (
    previous.ready !== next.ready ||
    previous.error !== next.error ||
    previous.folderError !== next.folderError ||
    !sameImageList(next.images, previous.images)
  )
}

async function resolveCatalogRoot(folder: string): Promise<{ root?: string; error: string }> {
  try {
    return { root: await realpath(folder), error: "" }
  } catch (error) {
    return { error: `${folder}: ${String(error)}` }
  }
}

type CatalogRuntime = {
  folder: string
  value: typeof Catalog.spec.state.Type
  cache: Map<string, CachedWallpaperEntry>
  pending: Promise<boolean> | undefined
  dirty: boolean
  watchError: string
  watchErrorVersion: number
  folderError: string
  fileErrors: string[]
  latestImages: (typeof Wallpaper.Type)[]
}

function publishCatalogState(runtime: CatalogRuntime, aborted: boolean, ready: boolean, changed: () => void): void {
  if (aborted) {
    return
  }
  const next = buildCatalogState(runtime.folder, ready, runtime.latestImages, {
    watchError: runtime.watchError,
    folderError: runtime.folderError,
    fileErrors: runtime.fileErrors,
  })
  if (!hasStateChanged(runtime.value, next)) {
    return
  }
  runtime.value = next
  changed()
}

function resetOnFolderFailure(runtime: CatalogRuntime, error: string): void {
  runtime.folderError = error
  runtime.fileErrors = []
  runtime.cache = new Map()
  runtime.latestImages = []
}

async function executeRefreshPass(options: {
  runtime: CatalogRuntime
  watcher: ReturnType<typeof createFolderWatcher>
  signal: AbortSignal
  limits: ScanLimits | undefined
  publish: (ready: boolean) => void
}): Promise<void> {
  const { runtime, watcher, signal, limits, publish } = options
  const isAborted = () => signal.aborted
  if (!runtime.folder) {
    publish(true)
    return
  }
  const errorVersionBeforeObserve = runtime.watchErrorVersion
  const observed = await watcher.ensureWatching()
  if (isAborted()) {
    return
  }
  if (observed.error) {
    runtime.watchError = observed.error
  } else if (runtime.watchErrorVersion === errorVersionBeforeObserve) {
    runtime.watchError = ""
  }
  const resolved = await resolveCatalogRoot(runtime.folder)
  if (!resolved.root) {
    resetOnFolderFailure(runtime, resolved.error)
    publish(true)
    return
  }
  runtime.folderError = ""
  if (observed.missingFolder) {
    runtime.dirty = true
  }
  const scanned = await scanWallpaperFolder(resolved.root, runtime.cache, signal, limits)
  if (isAborted()) {
    return
  }
  if (scanned.rootError) {
    resetOnFolderFailure(runtime, scanned.rootError)
    publish(true)
    return
  }
  runtime.cache = scanned.cache
  runtime.latestImages = scanned.images
  runtime.fileErrors = scanned.errors
  publish(true)
}

export function createCatalog(folder: string, changed: () => void, options: CatalogOptions = {}): WallpaperCatalog {
  const lifetime = new AbortController()
  const isAborted = () => lifetime.signal.aborted
  const reads = createConcurrencyLimiter(2)
  const runtime: CatalogRuntime = {
    folder,
    value: { folder, ready: !folder, images: [], error: "" },
    cache: new Map(),
    pending: undefined,
    dirty: false,
    watchError: "",
    watchErrorVersion: 0,
    folderError: "",
    fileErrors: [],
    latestImages: [],
  }

  const publish = (ready: boolean) => {
    publishCatalogState(runtime, isAborted(), ready, changed)
  }

  const watcher = createFolderWatcher(folder, {
    signal: lifetime.signal,
    onChange() {
      void refresh()
    },
    onError(message) {
      runtime.watchErrorVersion++
      runtime.watchError = message
      publish(runtime.value.ready)
    },
  })

  function refresh(): Promise<boolean> {
    if (isAborted()) {
      return Promise.resolve(false)
    }
    runtime.dirty = true
    if (runtime.pending) {
      return runtime.pending
    }
    runtime.pending = (async () => {
      const isDirty = () => runtime.dirty
      try {
        do {
          runtime.dirty = false
          await executeRefreshPass({ runtime, watcher, signal: lifetime.signal, limits: options.limits, publish })
        } while (isDirty() && !isAborted())
        return !isAborted() && !runtime.watchError && !runtime.folderError
      } catch (error) {
        runtime.folderError = String(error)
        publish(true)
        return false
      } finally {
        runtime.pending = undefined
      }
    })()
    return runtime.pending
  }

  return {
    state: () => runtime.value,
    refresh,
    read(request, signal = lifetime.signal) {
      const combined = signal === lifetime.signal ? lifetime.signal : AbortSignal.any([signal, lifetime.signal])
      return reads.run((runSignal) => readCachedImage(runtime.cache.get(request.id), request, runSignal), combined)
    },
    openMedia(request, signal = lifetime.signal) {
      const combined = signal === lifetime.signal ? lifetime.signal : AbortSignal.any([signal, lifetime.signal])
      return openCachedMedia(runtime.cache.get(request.id), request, combined)
    },
    dispose() {
      lifetime.abort()
      watcher.dispose()
      runtime.cache.clear()
    },
  }
}
