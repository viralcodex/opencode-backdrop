import type { MessageKey } from "./i18n/en"

export const WALLPAPER_ERROR_CODES = [
  "folders.invalidPath", "folders.notDirectory", "folders.unavailable", "folders.truncated", "folders.changeError",
  "image.typeError", "image.sizeError", "image.videoSizeError", "image.dimensionsError", "image.timeoutError",
  "image.readError", "image.decodeError", "image.missing", "image.changed", "image.useMediaUrl",
  "image.duplicateName", "image.duplicateImage", "image.uploadLimitError",
  "media.unavailable", "media.busy", "live.unavailable", "live.browserMissing",
] as const satisfies readonly MessageKey[]

export type WallpaperErrorCode = (typeof WALLPAPER_ERROR_CODES)[number]

const errorCodeSet: ReadonlySet<string> = new Set<string>(WALLPAPER_ERROR_CODES)

export function isWallpaperErrorCode(value: string): value is WallpaperErrorCode {
  return errorCodeSet.has(value)
}

export class WallpaperError extends Error {
  readonly code: WallpaperErrorCode
  readonly detail: string | undefined

  constructor(code: WallpaperErrorCode, options?: { detail?: string; cause?: unknown }) {
    super(code, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = "WallpaperError"
    this.code = code
    this.detail = options?.detail
  }
}

export function extractWallpaperErrorCode(error: unknown): WallpaperErrorCode | undefined {
  if (error instanceof WallpaperError) {
    return error.code
  }
  const raw = error instanceof Error ? error.message : String(error)
  const normalized = raw.replace(/^(?:WallpaperError|Error):\s*/, "").trim()
  return isWallpaperErrorCode(normalized) ? normalized : undefined
}

export type { MessageKey }

export function isAbortError(error: unknown): boolean {
  return (error instanceof DOMException || error instanceof Error) && error.name === "AbortError"
}

export function abortReason(signal: AbortSignal, fallbackMessage = "The operation was aborted."): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException(fallbackMessage, "AbortError")
}

export function errorMessage(error: unknown): string {
  return extractWallpaperErrorCode(error) ?? (error instanceof Error ? error.message : String(error))
}

