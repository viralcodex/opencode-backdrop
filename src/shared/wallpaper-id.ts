export const WALLPAPER_OFF_ID = "off"
export const LEGACY_CUSTOM_ID = "custom"
export const LEGACY_CUSTOM_VERSION = "custom"
export const FILE_ID_PREFIX = "file:"
export const UPLOAD_ID_PREFIX = "upload:"
export const UPLOAD_ID_PATTERN = /^(?:custom|upload:.+)$/

export function isFileWallpaperId(id: string): boolean {
  return id.startsWith(FILE_ID_PREFIX)
}

export function isUploadWallpaperId(id: string): boolean {
  return id === LEGACY_CUSTOM_ID || id.startsWith(UPLOAD_ID_PREFIX)
}

export function fileWallpaperId(filePath: string): string {
  return `${FILE_ID_PREFIX}${encodeURIComponent(filePath)}`
}

export function createUploadWallpaperId(uuid: string): string {
  return `${UPLOAD_ID_PREFIX}${uuid}`
}

export function wallpaperFilenameFromId(id: string): string {
  if (!isFileWallpaperId(id)) {
    return ""
  }
  try {
    return decodeURIComponent(id.slice(FILE_ID_PREFIX.length))
  } catch {
    return id.slice(FILE_ID_PREFIX.length)
  }
}
