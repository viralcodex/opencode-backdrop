import { Schema } from "effect"
import { maxImageBytes, maxImageDimension, maxImagePixels } from "./contract"
import { WallpaperError } from "./wallpaper-error"

const svgAnimationPattern = /<(?:animate\w*|set)\b|\banimation(?:-[\w-]+)?\s*[:=]/i

const PNG_HEADER_BYTES = 8
const PNG_CHUNK_OVERHEAD = 12
const PNG_CHUNK_ACTL = 0x6163544c
const PNG_CHUNK_IDAT = 0x49444154
const WEBP_VP8X_FLAG_OFFSET = 20
const WEBP_ANIMATION_BIT = 2

export const StoredImage = Schema.String.check(
  Schema.isPattern(/^(?:data:image\/(?:png|jpeg|webp|gif|apng);base64,[A-Za-z0-9+/]+={0,2})?$/),
  Schema.isMaxLength("data:image/jpeg;base64,".length + 4 * Math.ceil(maxImageBytes / 3)),
  Schema.makeFilter((image: string) => {
    const data = imageBytes(image)
    return image.length === 0 || (data.length % 4 === 0 && base64Size(data) <= maxImageBytes)
  }),
)

export function imageBytes(image: string): string {
  const comma = image.indexOf(",")
  return comma === -1 ? "" : image.slice(comma + 1)
}

export function mimeTypeFromDataUrl(image: string): string {
  if (!image.startsWith("data:")) {
    return ""
  }
  const semicolon = image.indexOf(";")
  const comma = image.indexOf(",")
  const end = semicolon !== -1 && (comma === -1 || semicolon < comma) ? semicolon : comma
  return end > 5 ? image.slice(5, end) : ""
}

export function base64Size(data: string): number {
  let padding = 0
  if (data.endsWith("==")) {
    padding = 2
  } else if (data.endsWith("=")) {
    padding = 1
  }
  return (data.length / 4) * 3 - padding
}

export function checkImageDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new WallpaperError("image.decodeError")
  }
  if (width > maxImageDimension || height > maxImageDimension || width * height > maxImagePixels) {
    throw new WallpaperError("image.dimensionsError")
  }
}

function isAnimatedWebp(data: Uint8Array): boolean {
  if (data.length <= WEBP_VP8X_FLAG_OFFSET) {
    return false
  }
  const chunkTag = new TextDecoder().decode(data.subarray(12, 16))
  const flags = data[WEBP_VP8X_FLAG_OFFSET]
  return chunkTag === "VP8X" && flags !== undefined && (flags & WEBP_ANIMATION_BIT) !== 0
}

function isAnimatedSvg(data: Uint8Array): boolean {
  const source = new TextDecoder().decode(data).replace(/<!--[\s\S]*?-->/g, "")
  return svgAnimationPattern.test(source)
}

function isAnimatedPng(data: Uint8Array): boolean {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let offset = PNG_HEADER_BYTES
  while (offset + PNG_CHUNK_OVERHEAD <= data.length) {
    const chunkLength = view.getUint32(offset)
    const chunkType = view.getUint32(offset + 4)
    if (chunkType === PNG_CHUNK_ACTL) {
      return offset + 16 <= data.length && view.getUint32(offset + 8) > 1
    }
    if (chunkType === PNG_CHUNK_IDAT) {
      return false
    }
    offset += chunkLength + PNG_CHUNK_OVERHEAD
  }
  return false
}

export function animatedImage(data: Uint8Array, type: string): boolean {
  if (type === "image/gif" || type === "image/apng") {
    return true
  }
  if (type === "image/webp") {
    return isAnimatedWebp(data)
  }
  if (type === "image/svg+xml") {
    return isAnimatedSvg(data)
  }
  if (type === "image/png") {
    return isAnimatedPng(data)
  }
  return false
}
