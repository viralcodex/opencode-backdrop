import { maxImageBytes, maxVideoBytes } from "./contract"

export type MediaKind = "video" | "html"

const mimeTypesByExtension: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".gif": "image/gif",
  ".apng": "image/apng",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".html": "text/html",
  ".htm": "text/html",
}

const rasterUploadTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/apng",
])

const posterPriorityByExtension: Readonly<Record<string, number>> = {
  ".png": 0,
  ".jpg": 1,
  ".jpeg": 2,
  ".webp": 3,
}
const posterPattern = /\.poster\.(?:png|jpe?g|webp)$/i
const wallpaperExtensionPattern = /\.(?:png|jpe?g|webp|svg|gif|apng|mp4|webm|html?)$/i

export function fileExtension(filePath: string): string {
  const slashIndex = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"))
  const dotIndex = filePath.lastIndexOf(".")
  if (dotIndex <= slashIndex + 1) {
    return ""
  }
  return filePath.slice(dotIndex).toLowerCase()
}

export function mediaTypeForPath(filePath: string): string | undefined {
  return mimeTypesByExtension[fileExtension(filePath)]
}

export function mediaKindForType(mimeType: string): MediaKind | undefined {
  if (mimeType.startsWith("video/")) {
    return "video"
  }
  if (mimeType === "text/html") {
    return "html"
  }
  return undefined
}

export function isRasterUploadType(mimeType: string): boolean {
  return rasterUploadTypes.has(mimeType)
}

export function maxBytesForType(mimeType: string): number {
  return mimeType.startsWith("video/") ? maxVideoBytes : maxImageBytes
}

export function isPosterFile(filePath: string): boolean {
  return posterPattern.test(filePath)
}

export function posterStem(filePath: string): string | undefined {
  const match = posterPattern.exec(filePath)
  if (!match) {
    return undefined
  }
  return filePath.slice(0, match.index)
}

export function posterPriority(filePath: string): number {
  return posterPriorityByExtension[fileExtension(filePath)] ?? 4
}

export function stripWallpaperExtension(name: string): string {
  const baseName = (name.split(/[\\/]/).at(-1) ?? name).trim()
  return baseName.replace(wallpaperExtensionPattern, "") || baseName
}
