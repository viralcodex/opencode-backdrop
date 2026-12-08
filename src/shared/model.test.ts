import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import {
  canRemoveWallpaper,
  checkWallpaperDuplicate,
  filterWallpapers,
  removeWallpaper,
  sameWallpaper,
  selectedWallpaper,
  setWallpaperEnabled,
  wallpaperCatalog,
  wallpaperTitle,
  type WallpaperChoice,
} from "./model"
import { initial, Preferences } from "./preferences"

const customImage = "data:image/png;base64,aGVsbG8="
const customUpload = { id: "custom", name: "Wallpaper", image: customImage }
const file: WallpaperChoice = { id: "file:example.png", title: "example", version: "1" }

function requireChoice(choice: WallpaperChoice | undefined, label: string): WallpaperChoice {
  if (!choice) {
    throw new Error(`Expected ${label} choice`)
  }
  return choice
}

test("filters static images separately from videos, HTML and animated image uploads", () => {
  const images = wallpaperCatalog(
    [
      { id: "static", title: "Static", version: "1" },
      { id: "video", title: "Video", version: "1", kind: "video" },
      { id: "html", title: "HTML", version: "1", kind: "html" },
    ],
    { images: [{ id: "upload:gif", name: "fish.gif", image: "data:image/gif;base64,R0lGODlh" }] },
  )
  expect(filterWallpapers(images, "all")).toBe(images)
  expect(filterWallpapers(images, "static").map((image) => image.id)).toEqual(["static"])
  expect(filterWallpapers(images, "live").map((image) => image.id)).toEqual(["video", "html", "upload:gif"])
})

test("invalidates cached choices when live metadata or poster versions change", () => {
  const poster = { id: "file:poster", version: "1" }
  const choice: WallpaperChoice = { id: "file:pond", title: "Pond", version: "1", kind: "html", poster }
  expect(sameWallpaper(choice, { ...choice })).toBe(true)
  expect(sameWallpaper(choice, { ...choice, kind: "video" })).toBe(false)
  expect(sameWallpaper(choice, { ...choice, animated: true })).toBe(false)
  expect(sameWallpaper(choice, { ...choice, poster: { ...poster, version: "2" } })).toBe(false)
  const { poster: _removed, ...withoutPoster } = choice
  expect(sameWallpaper(choice, withoutPoster)).toBe(false)
})

describe("removing wallpapers", () => {
  test("refuses to remove a folder image whether selected or not", () => {
    const choices = wallpaperCatalog([file], { images: [customUpload] })
    for (const selected of [file.id, "custom"]) {
      const settings = { ...initial, preset: selected, images: [customUpload], tint: 63, fit: "contain" as const }
      const before = structuredClone(settings)
      removeWallpaper(settings, file, choices)
      expect(settings).toEqual(before)
    }
  })

  test("removes an unselected uploaded image without changing the active folder wallpaper", () => {
    const settings = { ...initial, enabled: true, preset: file.id, images: [customUpload], tint: 63, fit: "contain" as const }
    const choices = wallpaperCatalog([file], settings)
    removeWallpaper(settings, requireChoice(choices.at(-1), "custom upload"), choices)
    const saved = Schema.decodeUnknownSync(Preferences)(JSON.parse(JSON.stringify(settings)))
    expect(saved).toEqual({ ...initial, enabled: true, preset: file.id, tint: 63, fit: "contain" })
    expect(wallpaperCatalog([{ ...file, version: "2" }], saved, choices).map((image) => image.id)).toEqual([file.id])
  })

  test.each([
    [true, [file], file.id, true],
    [false, [file], file.id, false],
    [true, [], "", false],
  ] as const)(
    "removing the active upload with enabled=%s and files=%j preserves appearance and chooses %s",
    (enabled, files, preset, shown) => {
      const settings = {
        ...initial,
        enabled,
        preset: "custom",
        images: [{ ...customUpload, name: "saved.png" }],
        tint: 63,
        fit: "contain" as const,
      }
      const choices = wallpaperCatalog(files, settings)
      removeWallpaper(settings, requireChoice(choices.at(-1), "custom upload"), choices)
      const expected = { ...initial, images: [], enabled: shown, preset, tint: 63, fit: "contain" as const }
      expect(settings).toEqual(expected)
      const saved = Schema.decodeUnknownSync(Preferences)(JSON.parse(JSON.stringify(settings)))
      expect(saved).toEqual(expected)
      expect(() => {
        checkWallpaperDuplicate({ name: "saved.png", image: customImage }, saved, wallpaperCatalog(files))
      }).not.toThrow()
    },
  )
})

describe("custom uploads", () => {
  test("removes saved uploads independently", () => {
    const settings = {
      ...initial,
      preset: "upload:first",
      images: [
        customUpload,
        { id: "upload:first", name: "first.png", image: "data:image/png;base64,YWxwaGE=" },
        { id: "upload:second", name: "second.webp", image: "data:image/webp;base64,YmV0YQ==" },
      ],
    }
    const choices = wallpaperCatalog([], settings)
    expect(choices.filter(canRemoveWallpaper).map((image) => wallpaperTitle(image, (key) => key))).toEqual([
      "Wallpaper",
      "first",
      "second",
    ])
    removeWallpaper(settings, requireChoice(choices.find((image) => image.id === "upload:first"), "first"), choices)
    expect(settings.preset).toBe("upload:second")
    expect(settings.images.map((image) => image.id)).toEqual(["custom", "upload:second"])
    const remaining = wallpaperCatalog([], settings)
    removeWallpaper(
      settings,
      requireChoice(remaining.find((image) => image.id === "upload:second"), "second"),
      remaining,
    )
    expect(settings.images).toEqual([customUpload])
  })

  test("resolves the selected upload or file and preserves saved filenames across refreshes", () => {
    const settings = { ...initial, preset: "custom", images: [{ ...customUpload, name: "My wallpaper.png" }] }
    const choices = wallpaperCatalog([file], settings)
    expect(selectedWallpaper(settings, choices)?.image).toBe(customImage)
    expect(selectedWallpaper({ ...settings, preset: file.id }, choices)).toBe(file)
    expect(wallpaperTitle(requireChoice(choices.at(-1), "custom upload"), (key) => key)).toBe("My wallpaper")
    expect(wallpaperCatalog([], settings, choices).at(-1)).toBe(choices.at(-1))
  })

  test("checks all upload and folder names after normalization and rejects repeated bytes regardless of MIME label", () => {
    const settings = {
      images: [
        { ...customUpload, name: "first.png" },
        { id: "upload:second", name: "saved.png", image: "data:image/webp;base64,YmV0YQ==" },
        { id: "upload:cafe", name: "Cafe\u0301.PNG", image: customImage },
      ],
    }
    for (const name of ["FIRST.jpg", "saved.png", " SAVED.PNG ", "Café.png"]) {
      expect(() => {
        checkWallpaperDuplicate({ name }, settings, [])
      }).toThrow("image.duplicateName")
    }
    for (const filePath of ["/images/nested/example.PNG", "C:\\images\\nested\\example.PNG"]) {
      expect(() => {
        checkWallpaperDuplicate(
          { name: "example.png" },
          initial,
          [{ id: `file:${encodeURIComponent(filePath)}`, title: "nested/example", version: "1" }],
        )
      }).toThrow("image.duplicateName")
    }
    for (const source of [
      customImage,
      customImage.replace("image/png", "image/jpeg"),
      "data:image/png;base64,YmV0YQ==",
    ]) {
      expect(() => {
        checkWallpaperDuplicate({ name: "renamed.png", image: source }, settings, [])
      }).toThrow("image.duplicateImage")
    }
    expect(() => {
      checkWallpaperDuplicate({ name: "different.png", image: "data:image/png;base64,b3RoZXI=" }, settings, [])
    }).not.toThrow()
  })
})

test("wallpaper on/off preserves the saved choice, falls back to available images, and stays off with an empty gallery", () => {
  const images: WallpaperChoice[] = [
    { id: "file:first.png", title: "first", version: "1" },
    { id: "custom", title: "custom", version: "1", image: customImage },
  ]
  const settings = { ...initial, enabled: true, preset: "custom", images: [customUpload], tint: 63, fit: "contain" as const }
  const saved = structuredClone(settings)
  setWallpaperEnabled(settings, false, images)
  expect(settings).toEqual({ ...saved, enabled: false })
  setWallpaperEnabled(settings, true, images)
  expect(settings).toEqual(saved)
  settings.preset = "missing"
  setWallpaperEnabled(settings, true, images)
  expect(settings.preset).toBe("file:first.png")
  setWallpaperEnabled(settings, true, [])
  expect(settings.enabled).toBe(false)
  expect(settings.preset).toBe("file:first.png")
})
