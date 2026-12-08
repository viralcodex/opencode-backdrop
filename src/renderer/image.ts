import { maxImageBytes } from "../shared/contract"
import { base64Size, checkImageDimensions } from "../shared/image-codec"
import { isRasterUploadType } from "../shared/media-types"
import { abortReason, WallpaperError } from "../shared/wallpaper-error"

const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/
const dataUrlPattern = /^data:(image\/(?:png|jpeg|webp|gif|apng|svg\+xml))(;base64)?,([\s\S]+)$/
const THUMBNAIL_MAX_WIDTH = 320
const THUMBNAIL_MAX_HEIGHT = 200

export function checkImage(file: Pick<File, "type" | "size">): void {
  if (!isRasterUploadType(file.type)) {
    throw new WallpaperError("image.typeError")
  }
  if (file.size === 0 || file.size > maxImageBytes) {
    throw new WallpaperError("image.sizeError")
  }
}

function isValidBase64Payload(data: string): boolean {
  return data.length % 4 === 0 && base64Size(data) <= maxImageBytes && base64Pattern.test(data)
}

function parseDataUrl(image: string): { type: string; encoded: boolean; data: string } {
  const match = dataUrlPattern.exec(image)
  const type = match?.[1]
  const encoded = Boolean(match?.[2])
  const data = match?.[3]
  if (!type || !data) {
    throw new WallpaperError("image.decodeError")
  }
  if (!encoded && type !== "image/svg+xml") {
    throw new WallpaperError("image.decodeError")
  }
  if (encoded && !isValidBase64Payload(data)) {
    throw new WallpaperError("image.decodeError")
  }
  return { type, encoded, data }
}

export function wallpaperBlob(image: string): Blob {
  const { type, encoded, data } = parseDataUrl(image)
  try {
    const bytes = encoded
      ? Uint8Array.from(atob(data), (character) => character.charCodeAt(0))
      : decodeURIComponent(data)
    const blob = new Blob([bytes], { type })
    if (blob.size === 0 || blob.size > maxImageBytes) {
      throw new WallpaperError("image.decodeError")
    }
    return blob
  } catch (cause) {
    if (cause instanceof WallpaperError) {
      throw cause
    }
    throw new WallpaperError("image.decodeError", { cause })
  }
}

export async function decodeWallpaper(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
  signal.throwIfAborted()
  const image = new Image()
  const cancel = () => {
    image.src = ""
  }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    image.src = url
    await image.decode()
    signal.throwIfAborted()
    checkImageDimensions(image.naturalWidth, image.naturalHeight)
    return image
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof WallpaperError) {
      throw cause
    }
    throw new WallpaperError("image.decodeError", { cause })
  } finally {
    signal.removeEventListener("abort", cancel)
  }
}

export type ThumbnailBlob = {
  blob: Blob
  width: number
  height: number
}

export async function thumbnailBlob(data: string, signal: AbortSignal): Promise<ThumbnailBlob> {
  signal.throwIfAborted()
  const url = URL.createObjectURL(wallpaperBlob(data))
  try {
    const image = await decodeWallpaper(url, signal)
    return await thumbnail(image, image.naturalWidth, image.naturalHeight, signal)
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function thumbnail(
  image: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  signal: AbortSignal,
): Promise<ThumbnailBlob> {
  signal.throwIfAborted()
  checkImageDimensions(sourceWidth, sourceHeight)
  const scale = Math.min(1, THUMBNAIL_MAX_WIDTH / sourceWidth, THUMBNAIL_MAX_HEIGHT / sourceHeight)
  const targetWidth = Math.max(1, Math.round(sourceWidth * scale))
  const targetHeight = Math.max(1, Math.round(sourceHeight * scale))
  const canvas = new OffscreenCanvas(targetWidth, targetHeight)
  const context = canvas.getContext("2d")
  if (!context) {
    throw new WallpaperError("image.decodeError")
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const blob = await canvas.convertToBlob({ type: "image/png" }).catch((cause: unknown) => {
    throw new WallpaperError("image.decodeError", { cause })
  })
  signal.throwIfAborted()
  return { blob, width: targetWidth, height: targetHeight }
}

export async function uploadImage(file: File, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  checkImage(file)
  const url = URL.createObjectURL(file)
  try {
    await decodeWallpaper(url, signal)
  } finally {
    URL.revokeObjectURL(url)
  }
  signal.throwIfAborted()
  const reader = new FileReader()
  const cancel = () => {
    reader.abort()
  }
  signal.addEventListener("abort", cancel, { once: true })
  return new Promise<string>((resolve, reject) => {
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new WallpaperError("image.readError"))
        return
      }
      resolve(reader.result)
    }
    reader.onerror = () => {
      reject(new WallpaperError("image.readError"))
    }
    reader.onabort = () => {
      reject(abortReason(signal, "Upload aborted."))
    }
    try {
      reader.readAsDataURL(file)
    } catch (cause) {
      reject(new WallpaperError("image.readError", { cause }))
    }
  }).finally(() => {
    signal.removeEventListener("abort", cancel)
  })
}
