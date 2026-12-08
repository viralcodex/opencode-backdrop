import { expect, test } from "bun:test"
import { maxImageBytes, maxVideoBytes } from "./contract"
import {
  fileExtension,
  isPosterFile,
  isRasterUploadType,
  maxBytesForType,
  mediaKindForType,
  mediaTypeForPath,
  posterPriority,
  posterStem,
  stripWallpaperExtension,
} from "./media-types"

test("classifies extensions, MIME types, media kinds, and size limits", () => {
  expect(fileExtension("/wallpapers/sunset.PNG")).toBe(".png")
  expect(fileExtension("/wallpapers/.hidden")).toBe("")
  expect(mediaTypeForPath("loop.MP4")).toBe("video/mp4")
  expect(mediaTypeForPath("pond.htm")).toBe("text/html")
  expect(mediaTypeForPath("notes.txt")).toBeUndefined()
  expect(mediaKindForType("video/webm")).toBe("video")
  expect(mediaKindForType("text/html")).toBe("html")
  expect(mediaKindForType("image/png")).toBeUndefined()
  expect(isRasterUploadType("image/apng")).toBe(true)
  expect(isRasterUploadType("image/svg+xml")).toBe(false)
  expect(maxBytesForType("video/mp4")).toBe(maxVideoBytes)
  expect(maxBytesForType("image/png")).toBe(maxImageBytes)
})

test("extracts poster stems, priorities, and stripped wallpaper names", () => {
  expect(isPosterFile("/wallpapers/pond.POSTER.PNG")).toBe(true)
  expect(isPosterFile("/wallpapers/pond.png")).toBe(false)
  expect(posterStem("/wallpapers/pond.poster.webp")).toBe("/wallpapers/pond")
  expect(posterStem("/wallpapers/pond.png")).toBeUndefined()
  expect(posterPriority("a.poster.png")).toBeLessThan(posterPriority("a.poster.jpg"))
  expect(posterPriority("a.poster.jpg")).toBeLessThan(posterPriority("a.poster.webp"))
  expect(stripWallpaperExtension("C:\\images\\Ocean View.WEBP")).toBe("Ocean View")
})
