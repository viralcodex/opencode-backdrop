import { expect, test } from "bun:test"
import en from "./i18n/en"
import {
  extractWallpaperErrorCode,
  formatCatalogErrorLine,
  formatWallpaperError,
  WallpaperError,
  type MessageKey,
} from "./wallpaper-error"

const translate = (key: MessageKey) => en[key]

test("extracts error codes from WallpaperError instances and IPC-serialized errors", () => {
  expect(extractWallpaperErrorCode(new WallpaperError("folders.notDirectory"))).toBe("folders.notDirectory")
  expect(extractWallpaperErrorCode(new Error("folders.notDirectory"))).toBe("folders.notDirectory")
  expect(extractWallpaperErrorCode(new Error("Error: folders.invalidPath"))).toBe("folders.invalidPath")
  expect(extractWallpaperErrorCode("WallpaperError: image.sizeError")).toBe("image.sizeError")
  expect(extractWallpaperErrorCode("unknown error")).toBeUndefined()
})

test("formats known error codes and uses caller-provided fallback for unexpected errors", () => {
  expect(formatWallpaperError(new WallpaperError("folders.notDirectory"), translate)).toBe(en["folders.notDirectory"])
  expect(formatWallpaperError(new Error("Error: image.decodeError"), translate)).toBe(en["image.decodeError"])
  expect(formatWallpaperError(new Error("boom"), translate)).toBe(`${en["image.readError"]} boom`)
  expect(formatWallpaperError(new Error("disk full"), translate, "folders.changeError")).toBe(
    `${en["folders.changeError"]} disk full`,
  )
})

test("translates both direct and file-prefixed catalog error lines", () => {
  expect(formatCatalogErrorLine("folders.truncated", translate)).toBe(en["folders.truncated"])
  expect(formatCatalogErrorLine("huge.mp4: image.videoSizeError", translate)).toBe(
    `huge.mp4: ${en["image.videoSizeError"]}`,
  )
  expect(formatCatalogErrorLine("/missing: ENOENT", translate)).toBe("/missing: ENOENT")
})
