import { expect, test } from "bun:test"
import en from "./i18n/en"
import {
  abortReason, errorMessage, extractWallpaperErrorCode, isAbortError, isWallpaperErrorCode,
  WallpaperError, WALLPAPER_ERROR_CODES,
} from "./wallpaper-error"

test("extracts typed and serialized codes, and keeps every code translated", () => {
  for (const code of WALLPAPER_ERROR_CODES) {
    expect(isWallpaperErrorCode(code)).toBe(true)
    expect(en[code]).toBeTruthy()
    for (const error of [new WallpaperError(code), new Error(code), `WallpaperError: ${code}`, `Error: ${code}`]) {
      expect(extractWallpaperErrorCode(error)).toBe(code)
      expect(errorMessage(error)).toBe(code)
    }
  }
  expect(isWallpaperErrorCode("unknown")).toBe(false)
  expect(extractWallpaperErrorCode("unknown")).toBeUndefined()
  expect(errorMessage(new Error("disk full"))).toBe("disk full")
  expect(errorMessage(123)).toBe("123")
})

test("preserves causes and cancellation reasons without treating ordinary errors as aborts", () => {
  const cause = new Error("cause")
  const error = new WallpaperError("image.readError", { cause, detail: "file" })
  expect(error.cause).toBe(cause)
  expect(error.detail).toBe("file")
  expect(error.name).toBe("WallpaperError")
  expect(abortReason(AbortSignal.abort(cause))).toBe(cause)
  expect(isAbortError(abortReason(AbortSignal.abort("cancel")))).toBe(true)
  expect(isAbortError(new DOMException("cancel", "AbortError"))).toBe(true)
  expect(isAbortError(Object.assign(new Error("cancel"), { name: "AbortError" }))).toBe(true)
  expect(isAbortError(cause)).toBe(false)
  expect(isAbortError({ name: "AbortError" })).toBe(false)
})
