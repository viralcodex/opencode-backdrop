import { open, realpath, type FileHandle } from "node:fs/promises"
import path from "node:path"
import { homedir } from "node:os"
import type { CatalogState, ImageRequest, Wallpaper } from "../shared/contract"
import { fileStamp, requireFileSize, scanWallpaperFolder, type CachedWallpaperEntry, type ScanLimits } from "./catalog-scan"
import { createFolderWatcher, type FolderWatcher } from "./catalog-watch"
import { createConcurrencyLimiter } from "../shared/limiter"
import { mediaTypeForPath } from "../shared/media-types"
import { abortReason, WallpaperError } from "../shared/wallpaper-error"

export type OpenedWallpaperMedia = { file: FileHandle; size: number; type: string; version: string }
export type ReadWallpaperBytes = { bytes: Buffer; type: string }
export interface CatalogOptions { limits?: ScanLimits }
export interface WallpaperCatalog {
  state(): CatalogState
  refresh(): Promise<boolean>
  read(request: ImageRequest, signal?: AbortSignal): Promise<string>
  readBytes(request: ImageRequest, signal?: AbortSignal): Promise<ReadWallpaperBytes>
  openMedia(request: ImageRequest, signal?: AbortSignal): Promise<OpenedWallpaperMedia>
  dispose(): void
}

export function wallpaperFolder(options: unknown): string {
  if (options === undefined) {
    return ""
  }
  const folders: unknown[] = Array.isArray(options) ? options : [options]
  const folder = folders[0]
  if (typeof folder !== "string" || !path.isAbsolute(folder)
    || !folders.every((entry) => typeof entry === "string" && entry.length > 0)) {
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
function requireNotAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw abortReason(signal)
  }
}
async function openVersionedFile(entry: CachedWallpaperEntry, signal: AbortSignal): Promise<OpenedWallpaperMedia> {
  requireNotAborted(signal)
  const type = mediaTypeForPath(entry.file)
  if (!type) {
    throw new WallpaperError("image.typeError")
  }
  const file = await open(entry.file, "r")
  try {
    requireNotAborted(signal)
    const info = await file.stat()
    requireNotAborted(signal)
    requireFileSize(info.size, type)
    if (!info.isFile() || fileStamp(info) !== entry.image.version) {
      throw new WallpaperError("image.changed")
    }
    return { file, size: info.size, type, version: entry.image.version }
  } catch (error) {
    await file.close()
    throw error
  }
}
async function readImageBytes(entry: CachedWallpaperEntry, signal: AbortSignal): Promise<ReadWallpaperBytes> {
  if (entry.image.kind) {
    throw new WallpaperError("image.useMediaUrl")
  }
  const { file, size, type, version } = await openVersionedFile(entry, signal)
  try {
    const buffer = Buffer.alloc(size + 1)
    let total = 0
    while (total < buffer.length) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(buffer, total, buffer.length - total, null)
      if (!bytesRead) {
        break
      }
      total += bytesRead
    }
    requireFileSize(total, type)
    if (fileStamp(await file.stat()) !== version) {
      throw new WallpaperError("image.changed")
    }
    return { bytes: buffer.subarray(0, total), type }
  } finally {
    await file.close()
  }
}

class Catalog implements WallpaperCatalog {
  private readonly lifetime = new AbortController()
  private readonly reads = createConcurrencyLimiter(4)
  private readonly watcher: FolderWatcher
  private value: CatalogState
  private cache = new Map<string, CachedWallpaperEntry>()
  private images: Wallpaper[] = []
  private errors: string[] = []
  private folderError = ""
  private watchError = ""
  private watchErrorVersion = 0
  private dirty = false
  private pending: Promise<boolean> | undefined

  constructor(private readonly folder: string, private readonly changed: () => void,
    private readonly options: CatalogOptions) {
    this.value = { folder, ready: !folder, images: [], error: "" }
    this.watcher = createFolderWatcher(folder, {
      signal: this.lifetime.signal,
      onChange: () => { void this.refresh() },
      onError: (message) => {
        this.watchErrorVersion++
        this.watchError = message
        this.publish(this.value.ready)
      },
    })
  }
  private aborted(): boolean { return this.lifetime.signal.aborted }
  private needsRefresh(): boolean { return this.dirty }
  private publish(ready: boolean): void {
    if (this.aborted()) {
      return
    }
    const folderError = this.folderError || this.watchError || undefined
    const error = [...new Set([this.watchError, this.folderError, ...this.errors].filter(Boolean))].sort().join("\n")
    const same = this.images.length === this.value.images.length
      && this.images.every((image, i) => image === this.value.images[i])
    if (same && ready === this.value.ready && error === this.value.error && folderError === this.value.folderError) {
      return
    }
    this.value = { folder: this.folder, ready, images: this.images, error, ...(folderError ? { folderError } : {}) }
    this.changed()
  }
  private fail(error: string): void {
    this.folderError = error
    this.errors = []
    this.cache.clear()
    this.images = []
    this.publish(true)
  }
  private async scan(): Promise<void> {
    if (!this.folder) {
      this.publish(true)
      return
    }
    const version = this.watchErrorVersion
    const observed = await this.watcher.ensureWatching()
    if (this.aborted()) {
      return
    }
    if (observed.error || version === this.watchErrorVersion) {
      this.watchError = observed.error
    }
    let root: string
    try {
      root = await realpath(this.folder)
    } catch (error) {
      this.fail(`${this.folder}: ${String(error)}`)
      return
    }
    this.folderError = ""
    if (observed.missingFolder) {
      this.dirty = true
    }
    const result = await scanWallpaperFolder(root, this.cache, this.lifetime.signal, this.options.limits)
    if (this.aborted()) {
      return
    }
    if (result.rootError) {
      this.fail(result.rootError)
      return
    }
    this.cache = result.cache
    this.images = result.images
    this.errors = result.errors
    this.publish(true)
  }
  private async drain(): Promise<boolean> {
    try {
      do {
        this.dirty = false
        await this.scan()
      } while (this.needsRefresh() && !this.aborted())
      return !this.aborted() && !this.watchError && !this.folderError
    } catch (error) {
      this.folderError = String(error)
      this.publish(true)
      return false
    } finally {
      this.pending = undefined
    }
  }
  private entry(request: ImageRequest): CachedWallpaperEntry {
    const entry = this.cache.get(request.id)
    if (!entry || entry.image.version !== request.version) {
      throw new WallpaperError("image.missing")
    }
    return entry
  }
  private signal(signal?: AbortSignal): AbortSignal {
    return signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal
  }
  state(): CatalogState { return this.value }
  refresh(): Promise<boolean> {
    if (this.aborted()) {
      return Promise.resolve(false)
    }
    this.dirty = true
    this.pending ??= this.drain()
    return this.pending
  }
  readBytes(request: ImageRequest, signal?: AbortSignal): Promise<ReadWallpaperBytes> {
    return this.reads.run((active) => readImageBytes(this.entry(request), active), this.signal(signal))
  }
  async read(request: ImageRequest, signal?: AbortSignal): Promise<string> {
    const { bytes, type } = await this.readBytes(request, signal)
    return `data:${type};base64,${bytes.toString("base64")}`
  }
  async openMedia(request: ImageRequest, signal?: AbortSignal): Promise<OpenedWallpaperMedia> {
    const active = this.signal(signal)
    requireNotAborted(active)
    const entry = this.entry(request)
    if (!entry.image.kind) {
      throw new WallpaperError("image.missing")
    }
    return openVersionedFile(entry, active)
  }
  dispose(): void {
    this.lifetime.abort()
    this.watcher.dispose()
    this.cache.clear()
  }
}

export function createCatalog(folder: string, changed: () => void, options: CatalogOptions = {}): WallpaperCatalog {
  const catalog = new Catalog(folder, changed, options)
  // Consumers pass these methods as callbacks and spread the catalog into wrappers.
  return {
    state: () => catalog.state(), refresh: () => catalog.refresh(),
    read: (request, signal) => catalog.read(request, signal),
    readBytes: (request, signal) => catalog.readBytes(request, signal),
    openMedia: (request, signal) => catalog.openMedia(request, signal), dispose: () => { catalog.dispose() },
  }
}
