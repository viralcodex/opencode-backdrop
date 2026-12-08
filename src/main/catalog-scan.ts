import type { Dirent } from "node:fs"
import { open, readdir, realpath, stat } from "node:fs/promises"
import path from "node:path"
import type { Wallpaper } from "../shared/contract"
import { animatedImage } from "../shared/image-codec"
import {
  isPosterFile,
  maxBytesForType,
  mediaKindForType,
  mediaTypeForPath,
  posterPriority,
  posterStem,
} from "../shared/media-types"
import { errorMessage, WallpaperError } from "../shared/wallpaper-error"
import { fileWallpaperId } from "../shared/wallpaper-id"

export const maxCatalogFiles = 2000

const ANIMATION_INSPECT_BYTES = 64 * 1024

export type CachedWallpaperEntry = {
  file: string
  image: typeof Wallpaper.Type
}

export type FileStampStats = {
  size: number
  mtimeMs: number
  ctimeMs: number
  dev: number
  ino: number
}

export interface ScanLimits {
  maxFiles?: number
}

type WalkState = {
  root: string
  maxFiles: number
  visitedDirectories: Set<string>
  pendingDirectories: string[]
  files: Set<string>
  errors: string[]
  truncated: boolean
}

function isInsideRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

export function fileStamp(info: FileStampStats): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
}

export function requireFileSize(size: number, mimeType: string): void {
  const limit = maxBytesForType(mimeType)
  if (size === 0 || size > limit) {
    throw new WallpaperError(mimeType.startsWith("video/") ? "image.videoSizeError" : "image.sizeError")
  }
}

export async function isAnimatedFile(filePath: string, mimeType: string): Promise<boolean> {
  if (mimeType === "image/gif" || mimeType === "image/apng") {
    return true
  }
  const inspectable = mimeType === "image/png" || mimeType === "image/webp" || mimeType === "image/svg+xml"
  if (!inspectable || isPosterFile(filePath)) {
    return false
  }
  const handle = await open(filePath, "r")
  try {
    const buffer = Buffer.alloc(ANIMATION_INSPECT_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return animatedImage(buffer.subarray(0, bytesRead), mimeType)
  } finally {
    await handle.close()
  }
}

function addSupportedFile(filePath: string, state: WalkState): void {
  if (state.files.has(filePath)) {
    return
  }
  if (state.files.size >= state.maxFiles) {
    state.truncated = true
    return
  }
  state.files.add(filePath)
}

function enqueueDirectory(directory: string, state: WalkState): void {
  if (!state.visitedDirectories.has(directory)) {
    state.visitedDirectories.add(directory)
    state.pendingDirectories.push(directory)
  }
}

async function resolveSymlinkEntry(entryPath: string, entryName: string, state: WalkState): Promise<void> {
  const resolved = await realpath(entryPath)
  if (!isInsideRoot(state.root, resolved)) {
    return
  }
  const info = await stat(resolved)
  if (info.isDirectory()) {
    enqueueDirectory(resolved, state)
    return
  }
  if (info.isFile() && (mediaTypeForPath(resolved) ?? mediaTypeForPath(entryName))) {
    addSupportedFile(resolved, state)
  }
}

async function processDirectoryEntry(directory: string, entry: Dirent, state: WalkState): Promise<void> {
  const fullPath = path.join(directory, entry.name)
  if (entry.isDirectory()) {
    enqueueDirectory(fullPath, state)
    return
  }
  if (entry.isFile()) {
    if (mediaTypeForPath(entry.name)) {
      addSupportedFile(fullPath, state)
    }
    return
  }
  if (entry.isSymbolicLink()) {
    try {
      await resolveSymlinkEntry(fullPath, entry.name, state)
    } catch (error) {
      state.errors.push(`${fullPath}: ${String(error)}`)
    }
  }
}

async function scanDirectory(directory: string, state: WalkState, signal: AbortSignal): Promise<string | undefined> {
  let entries: Dirent[]
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (directory === state.root) {
      return `${state.root}: ${String(error)}`
    }
    state.errors.push(`${path.relative(state.root, directory)}: ${String(error)}`)
    return undefined
  }
  const isAborted = () => signal.aborted
  for (const entry of entries) {
    if (isAborted() || state.truncated) {
      break
    }
    await processDirectoryEntry(directory, entry, state)
  }
  return undefined
}

export async function walkWallpaperFiles(
  root: string,
  signal: AbortSignal,
  limits: ScanLimits = {},
): Promise<{ files: Set<string>; errors: string[]; rootError: string; truncated: boolean }> {
  const state: WalkState = {
    root,
    maxFiles: limits.maxFiles ?? maxCatalogFiles,
    visitedDirectories: new Set<string>([root]),
    pendingDirectories: [root],
    files: new Set<string>(),
    errors: [],
    truncated: false,
  }
  const isAborted = () => signal.aborted

  while (state.pendingDirectories.length > 0 && !isAborted() && !state.truncated) {
    const directory = state.pendingDirectories.pop()
    if (!directory) {
      continue
    }
    const rootError = await scanDirectory(directory, state, signal)
    if (rootError) {
      return { files: new Set(), errors: [], rootError, truncated: false }
    }
  }

  if (state.truncated) {
    state.errors.push("folders.truncated")
  }
  return { files: state.files, errors: state.errors, rootError: "", truncated: state.truncated }
}

function indexPostersByStem(entries: ReadonlyMap<string, CachedWallpaperEntry>): Map<string, CachedWallpaperEntry> {
  const postersByStem = new Map<string, CachedWallpaperEntry>()
  for (const entry of entries.values()) {
    const stem = posterStem(entry.file)
    if (stem === undefined) {
      continue
    }
    const existing = postersByStem.get(stem)
    if (existing && posterPriority(existing.file) <= posterPriority(entry.file)) {
      continue
    }
    postersByStem.set(stem, entry)
  }
  return postersByStem
}

function applyPoster(entry: CachedWallpaperEntry, matchedPoster: typeof Wallpaper.Type | undefined): void {
  const currentPoster = entry.image.poster
  if (currentPoster?.id === matchedPoster?.id && currentPoster?.version === matchedPoster?.version) {
    return
  }
  if (matchedPoster) {
    entry.image = { ...entry.image, poster: { id: matchedPoster.id, version: matchedPoster.version } }
    return
  }
  const { poster: _removed, ...withoutPoster } = entry.image
  entry.image = withoutPoster
}

export function pairWallpaperPosters(entries: ReadonlyMap<string, CachedWallpaperEntry>): void {
  const postersByStem = indexPostersByStem(entries)
  for (const entry of entries.values()) {
    if (!entry.image.kind) {
      continue
    }
    const extension = path.extname(entry.file)
    const stem = extension ? entry.file.slice(0, -extension.length) : entry.file
    applyPoster(entry, postersByStem.get(stem)?.image)
  }
}

async function buildEntry(
  root: string,
  filePath: string,
  previousCache: ReadonlyMap<string, CachedWallpaperEntry>,
): Promise<CachedWallpaperEntry | undefined> {
  const mimeType = mediaTypeForPath(filePath)
  if (!mimeType) {
    return undefined
  }
  const info = await stat(filePath)
  requireFileSize(info.size, mimeType)
  const version = fileStamp(info)
  const id = fileWallpaperId(filePath)
  const relativePath = path.relative(root, filePath)
  const extension = path.extname(filePath)
  const title = extension ? relativePath.slice(0, -extension.length) : relativePath
  const previous = previousCache.get(id)
  if (previous && previous.image.version === version && previous.image.title === title) {
    return { file: filePath, image: previous.image }
  }
  const kind = mediaKindForType(mimeType)
  const animated = await isAnimatedFile(filePath, mimeType)
  const image: typeof Wallpaper.Type = {
    id,
    title,
    version,
    ...(kind ? { kind } : {}),
    ...(animated ? { animated: true } : {}),
  }
  return { file: filePath, image }
}

export async function scanWallpaperFolder(
  root: string,
  previousCache: ReadonlyMap<string, CachedWallpaperEntry>,
  signal: AbortSignal,
  limits?: ScanLimits,
): Promise<{
  cache: Map<string, CachedWallpaperEntry>
  images: (typeof Wallpaper.Type)[]
  errors: string[]
  rootError: string
}> {
  const walked = await walkWallpaperFiles(root, signal, limits)
  if (walked.rootError) {
    return { cache: new Map(), images: [], errors: [], rootError: walked.rootError }
  }
  const errors = [...walked.errors]
  const cache = new Map<string, CachedWallpaperEntry>()

  for (const filePath of walked.files) {
    if (signal.aborted) {
      break
    }
    try {
      const entry = await buildEntry(root, filePath, previousCache)
      if (entry) {
        cache.set(entry.image.id, entry)
      }
    } catch (error) {
      errors.push(`${path.relative(root, filePath)}: ${errorMessage(error)}`)
    }
  }

  if (!signal.aborted) {
    pairWallpaperPosters(cache)
  }

  const images = [...cache.values()]
    .filter((entry) => !isPosterFile(entry.file))
    .map((entry) => entry.image)
    .sort((left, right) => left.id.localeCompare(right.id))

  return { cache, images, errors, rootError: "" }
}
