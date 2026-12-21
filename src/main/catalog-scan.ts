import type { Dirent } from "node:fs"
import { open, readdir, realpath, stat } from "node:fs/promises"
import path from "node:path"
import type { Wallpaper } from "../shared/contract"
import { animatedImage } from "../shared/image-codec"
import {
  isPosterFile, fileWallpaperId, maxBytesForType, mediaKindForType, mediaTypeForPath, posterPriority, posterStem,
} from "../shared/media-types"
import { errorMessage, WallpaperError } from "../shared/wallpaper-error"

export type CachedWallpaperEntry = { file: string; image: Wallpaper }
export type FileStampStats = { size: number; mtimeMs: number; ctimeMs: number; dev: number; ino: number }
export interface ScanLimits { maxFiles?: number }
type Walk = {
  root: string
  maxFiles: number
  directories: string[]
  visited: Set<string>
  files: Set<string>
  errors: string[]
  truncated: boolean
}
type ScanResult = { cache: Map<string, CachedWallpaperEntry>; images: Wallpaper[]; errors: string[]; rootError: string }

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}
function supported(entry: Dirent): boolean {
  return entry.isDirectory() || entry.isSymbolicLink() || (entry.isFile() && !!mediaTypeForPath(entry.name))
}
export function fileStamp(info: FileStampStats): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
}
export function requireFileSize(size: number, type: string): void {
  if (size === 0 || size > maxBytesForType(type)) {
    throw new WallpaperError(type.startsWith("video/") ? "image.videoSizeError" : "image.sizeError")
  }
}
async function isAnimatedFile(file: string, type: string): Promise<boolean> {
  if (type === "image/gif" || type === "image/apng") {
    return true
  }
  if (!["image/png", "image/webp", "image/svg+xml"].includes(type) || isPosterFile(file)) {
    return false
  }
  const handle = await open(file, "r")
  try {
    const buffer = Buffer.alloc(64 * 1024)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return animatedImage(buffer.subarray(0, bytesRead), type)
  } finally {
    await handle.close()
  }
}
async function visit(file: string, walk: Walk): Promise<void> {
  const resolved = await realpath(file)
  if (!inside(walk.root, resolved)) {
    return
  }
  const info = await stat(resolved)
  if (info.isDirectory() && !walk.visited.has(resolved)) {
    walk.visited.add(resolved)
    walk.directories.push(resolved)
  }
  if (!info.isFile() || !mediaTypeForPath(resolved) || walk.files.has(resolved)) {
    return
  }
  if (walk.files.size >= walk.maxFiles) {
    walk.truncated = true
    return
  }
  walk.files.add(resolved)
}
async function scanDirectory(directory: string, walk: Walk, signal: AbortSignal): Promise<string> {
  let entries: Dirent[]
  try {
    if (!inside(walk.root, await realpath(directory))) {
      return ""
    }
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    const message = `${path.relative(walk.root, directory)}: ${String(error)}`
    if (directory === walk.root) {
      return `${walk.root}: ${String(error)}`
    }
    walk.errors.push(message)
    return ""
  }
  const aborted = () => signal.aborted
  for (const entry of entries) {
    if (aborted() || walk.truncated) {
      break
    }
    if (!supported(entry)) {
      continue
    }
    const file = path.join(directory, entry.name)
    try {
      await visit(file, walk)
    } catch (error) {
      walk.errors.push(`${file}: ${String(error)}`)
    }
  }
  return ""
}
async function walkFiles(root: string, signal: AbortSignal, limits: ScanLimits = {})
  : Promise<Walk & { rootError: string }> {
  const walk: Walk & { rootError: string } = {
    root, maxFiles: limits.maxFiles ?? 2000, directories: [root], visited: new Set([root]),
    files: new Set(), errors: [], truncated: false, rootError: "",
  }
  const aborted = () => signal.aborted
  while (walk.directories.length && !aborted() && !walk.truncated) {
    const directory = walk.directories.pop()
    if (directory) {
      walk.rootError = await scanDirectory(directory, walk, signal)
    }
    if (walk.rootError) {
      break
    }
  }
  if (walk.truncated) {
    walk.errors.push("folders.truncated")
  }
  return walk
}
function indexPosters(cache: ReadonlyMap<string, CachedWallpaperEntry>): Map<string, CachedWallpaperEntry> {
  const posters = new Map<string, CachedWallpaperEntry>()
  for (const entry of cache.values()) {
    const stem = posterStem(entry.file)
    if (stem !== undefined && posterPriority(entry.file) < (posterPriority(posters.get(stem)?.file ?? ""))) {
      posters.set(stem, entry)
    }
  }
  return posters
}
function applyPoster(entry: CachedWallpaperEntry, matched: Wallpaper | undefined): void {
  const current = entry.image.poster
  if (current?.id !== matched?.id || current?.version !== matched?.version) {
    const { poster: _removed, ...image } = entry.image
    entry.image = matched ? { ...image, poster: { id: matched.id, version: matched.version } } : image
  }
}
function pairPosters(cache: ReadonlyMap<string, CachedWallpaperEntry>): void {
  const posters = indexPosters(cache)
  for (const entry of cache.values()) {
    if (entry.image.kind) {
      const stem = entry.file.slice(0, -path.extname(entry.file).length)
      applyPoster(entry, posters.get(stem)?.image)
    }
  }
}
async function buildEntry(root: string, file: string, previous: ReadonlyMap<string, CachedWallpaperEntry>)
  : Promise<CachedWallpaperEntry | undefined> {
  const type = mediaTypeForPath(file)
  if (!type || !inside(root, await realpath(file))) {
    return undefined
  }
  const info = await stat(file)
  if (!info.isFile()) {
    return undefined
  }
  requireFileSize(info.size, type)
  const version = fileStamp(info)
  const id = fileWallpaperId(file)
  const relative = path.relative(root, file)
  const title = relative.slice(0, -path.extname(file).length)
  const cached = previous.get(id)?.image
  if (cached?.version === version && cached.title === title) {
    return { file, image: cached }
  }
  const kind = mediaKindForType(type)
  const animated = await isAnimatedFile(file, type)
  return { file, image: { id, title, version, ...(kind ? { kind } : {}), ...(animated ? { animated: true } : {}) } }
}
export async function scanWallpaperFolder(root: string, previous: ReadonlyMap<string, CachedWallpaperEntry>,
  signal: AbortSignal, limits?: ScanLimits): Promise<ScanResult> {
  const walk = await walkFiles(root, signal, limits)
  const cache = new Map<string, CachedWallpaperEntry>()
  if (walk.rootError) {
    return { cache, images: [], errors: [], rootError: walk.rootError }
  }
  for (const file of walk.files) {
    if (signal.aborted) {
      break
    }
    try {
      const entry = await buildEntry(root, file, previous)
      if (entry) {
        cache.set(entry.image.id, entry)
      }
    } catch (error) {
      walk.errors.push(`${path.relative(root, file)}: ${errorMessage(error)}`)
    }
  }
  if (!signal.aborted) {
    pairPosters(cache)
  }
  const images = [...cache.values()].filter((entry) => !isPosterFile(entry.file)).map((entry) => entry.image)
    .sort((left, right) => left.id.localeCompare(right.id))
  return { cache, images, errors: walk.errors, rootError: "" }
}
