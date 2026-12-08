import type { MessageKey, Translator } from "./i18n/en"

export const WALLPAPER_ERROR_CODES = [
  "folders.invalidPath",
  "folders.notDirectory",
  "folders.unavailable",
  "folders.truncated",
  "folders.changeError",
  "image.typeError",
  "image.sizeError",
  "image.videoSizeError",
  "image.dimensionsError",
  "image.timeoutError",
  "image.readError",
  "image.decodeError",
  "image.missing",
  "image.changed",
  "image.useMediaUrl",
  "image.duplicateName",
  "image.duplicateImage",
  "image.uploadLimitError",
  "media.unavailable",
  "media.busy",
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

export function isWallpaperError(error: unknown): error is WallpaperError {
  return error instanceof WallpaperError
}

export function extractWallpaperErrorCode(error: unknown): WallpaperErrorCode | undefined {
  if (isWallpaperError(error)) {
    return error.code
  }
  const raw = error instanceof Error ? error.message : String(error)
  if (isWallpaperErrorCode(raw)) {
    return raw
  }
  const normalized = raw.replace(/^(?:WallpaperError|Error):\s*/, "").trim()
  if (isWallpaperErrorCode(normalized)) {
    return normalized
  }
  return undefined
}

export function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") {
    return true
  }
  if (error instanceof Error && error.name === "AbortError") {
    return true
  }
  return false
}

export function abortReason(signal: AbortSignal, fallbackMessage = "The operation was aborted."): Error {
  if (signal.reason instanceof Error) {
    return signal.reason
  }
  return new DOMException(fallbackMessage, "AbortError")
}

export function errorMessage(error: unknown): string {
  const code = extractWallpaperErrorCode(error)
  if (code) {
    return code
  }
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

export function formatWallpaperError(
  error: unknown,
  t: Translator,
  fallback: MessageKey = "image.readError",
): string {
  const code = extractWallpaperErrorCode(error)
  if (code) {
    return t(code)
  }
  const message = error instanceof Error ? error.message : String(error)
  return `${t(fallback)} ${message}`
}

export function formatCatalogErrorLine(line: string, t: Translator): string {
  const directCode = extractWallpaperErrorCode(line)
  if (directCode) {
    return t(directCode)
  }
  const separator = line.lastIndexOf(": ")
  if (separator === -1) {
    return line
  }
  const suffix = line.slice(separator + 2)
  const suffixCode = extractWallpaperErrorCode(suffix)
  if (suffixCode) {
    return `${line.slice(0, separator)}: ${t(suffixCode)}`
  }
  return line
}

export type { MessageKey, Translator }
