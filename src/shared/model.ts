import type { Wallpaper } from "./contract"
import { animatedImage, imageBytes, mimeTypeFromDataUrl } from "./image-codec"
import { stripWallpaperExtension } from "./media-types"
import { initial, type UploadedWallpaper, type WallpaperPreferences } from "./preferences"
import { WallpaperError, type Translator } from "./wallpaper-error"
import {
  createUploadWallpaperId,
  isFileWallpaperId,
  isUploadWallpaperId,
  LEGACY_CUSTOM_VERSION,
  WALLPAPER_OFF_ID,
  wallpaperFilenameFromId,
} from "./wallpaper-id"

export { createUploadWallpaperId, isFileWallpaperId, isUploadWallpaperId, WALLPAPER_OFF_ID }

// 65,535 raw bytes encoded as base64 (ceil(65535 / 3) * 4 = 87,380 chars), enough to inspect
// PNG acTL, WebP VP8X, and SVG animation tags without decoding multi-megabyte uploads.
const ANIMATION_HEADER_BASE64_LENGTH = 87380

export type WallpaperChoice = typeof Wallpaper.Type & {
  readonly image?: string
}

type SavedImages = Pick<WallpaperPreferences, "images">

export function cloneWallpaperChoice(choice: WallpaperChoice): WallpaperChoice {
  return {
    id: choice.id,
    title: choice.title,
    version: choice.version,
    ...(choice.kind !== undefined ? { kind: choice.kind } : {}),
    ...(choice.animated !== undefined ? { animated: choice.animated } : {}),
    ...(choice.image !== undefined ? { image: choice.image } : {}),
    ...(choice.poster !== undefined
      ? { poster: { id: choice.poster.id, version: choice.poster.version } }
      : {}),
  }
}

function samePoster(left: WallpaperChoice["poster"], right: WallpaperChoice["poster"]): boolean {
  return left?.id === right?.id && left?.version === right?.version
}

export function sameWallpaper(left: WallpaperChoice | undefined, right: WallpaperChoice | undefined): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  return (
    left.id === right.id &&
    left.version === right.version &&
    left.image === right.image &&
    left.kind === right.kind &&
    left.animated === right.animated &&
    samePoster(left.poster, right.poster)
  )
}

export function sameMediaIdentity(left: WallpaperChoice | undefined, right: WallpaperChoice | undefined): boolean {
  return left?.id === right?.id && left?.version === right?.version && left?.kind === right?.kind
}

export type WallpaperFilter = "all" | "static" | "live"

export function isLiveWallpaper(choice: WallpaperChoice): boolean {
  return choice.kind !== undefined || choice.animated === true
}

export function filterWallpapers(
  images: readonly WallpaperChoice[],
  filter: WallpaperFilter,
): readonly WallpaperChoice[] {
  if (filter === "all") {
    return images
  }
  const wantLive = filter === "live"
  return images.filter((image) => isLiveWallpaper(image) === wantLive)
}

export function selectedWallpaper(
  settings: Pick<WallpaperPreferences, "preset">,
  images: readonly WallpaperChoice[],
): WallpaperChoice | undefined {
  return images.find((image) => image.id === settings.preset)
}

function buildUploadChoice(
  upload: UploadedWallpaper,
  previousById: ReadonlyMap<string, WallpaperChoice>,
): WallpaperChoice {
  const title = stripWallpaperExtension(upload.name)
  const cached = previousById.get(upload.id)
  if (cached && cached.image === upload.image && cached.title === title) {
    return cached
  }
  const type = mimeTypeFromDataUrl(upload.image)
  const encodedPrefix = imageBytes(upload.image).slice(0, ANIMATION_HEADER_BASE64_LENGTH)
  const header = Uint8Array.from(atob(encodedPrefix), (character) => character.charCodeAt(0))
  const animated = animatedImage(header, type)
  if (animated) {
    return { id: upload.id, title, version: LEGACY_CUSTOM_VERSION, image: upload.image, animated: true }
  }
  return { id: upload.id, title, version: LEGACY_CUSTOM_VERSION, image: upload.image }
}

export function wallpaperCatalog(
  images: readonly (typeof Wallpaper.Type)[] = [],
  settings: SavedImages = initial,
  previous: readonly WallpaperChoice[] = [],
): WallpaperChoice[] {
  const previousById = new Map(previous.map((image) => [image.id, image]))
  return [
    ...images,
    ...settings.images.map((upload) => buildUploadChoice(upload, previousById)),
  ]
}

export function canRemoveWallpaper(choice: Pick<WallpaperChoice, "id">): boolean {
  return isUploadWallpaperId(choice.id)
}

export function removeWallpaper(
  draft: { enabled: boolean; preset: string; images: readonly UploadedWallpaper[] },
  choice: WallpaperChoice,
  images: readonly WallpaperChoice[],
): void {
  if (!canRemoveWallpaper(choice)) {
    return
  }
  draft.images = draft.images.filter((image) => image.id !== choice.id)
  if (draft.preset !== choice.id) {
    return
  }
  const removedIndex = images.findIndex((image) => image.id === choice.id)
  const next = images[removedIndex + 1] ?? images.find((image) => image.id !== choice.id)
  draft.preset = next?.id ?? initial.preset
  if (!next) {
    draft.enabled = false
  }
}

export function changeWallpaper(draft: { enabled: boolean; preset: string }, choice: string): void {
  const enabling = choice !== WALLPAPER_OFF_ID
  draft.enabled = enabling
  if (enabling) {
    draft.preset = choice
  }
}

export function setWallpaperEnabled(
  draft: { enabled: boolean; preset: string },
  enabled: boolean,
  images: readonly WallpaperChoice[],
): void {
  if (!enabled) {
    changeWallpaper(draft, WALLPAPER_OFF_ID)
    return
  }
  const nextId = selectedWallpaper(draft, images)?.id ?? images[0]?.id ?? WALLPAPER_OFF_ID
  changeWallpaper(draft, nextId)
}

export function wallpaperTitle(image: WallpaperChoice, t: Translator): string {
  if (canRemoveWallpaper(image)) {
    return image.title || t("image.custom")
  }
  return image.title
}

export function checkWallpaperDuplicate(
  upload: { name: string; image?: string },
  settings: SavedImages,
  images: readonly WallpaperChoice[],
): void {
  const key = filenameKey(upload.name)
  const bytes = imageBytes(upload.image ?? "")
  for (const saved of settings.images) {
    if (saved.name && filenameKey(saved.name) === key) {
      throw new WallpaperError("image.duplicateName")
    }
    if (bytes && bytes === imageBytes(saved.image)) {
      throw new WallpaperError("image.duplicateImage")
    }
  }
  for (const image of images) {
    const filename = wallpaperFilenameFromId(image.id)
    if (filename && filenameKey(filename) === key) {
      throw new WallpaperError("image.duplicateName")
    }
  }
}

function filenameKey(name: string): string {
  return stripWallpaperExtension(name).normalize("NFC").toLowerCase()
}
