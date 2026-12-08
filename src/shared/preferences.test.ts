import { expect, test } from "bun:test"
import { Schema } from "effect"
import { Preferences, StoredPreferences, initial, slideshowControls } from "./preferences"
import { wallpaperBackground } from "../renderer/style"

test("starts with wallpaper off and no selection while retaining unknown selections from old saves", () => {
  expect(Schema.decodeUnknownSync(Preferences)(initial)).toMatchObject({ enabled: false, preset: "", images: [] })
  const saved = { ...initial, enabled: true, preset: "legacy-selection" }
  expect(Schema.decodeUnknownSync(Preferences)(saved)).toEqual(saved)
})

test("migrates legacy uploads and strength once, writing only canonical fields", () => {
  const image = "data:image/png;base64,YWJj"
  for (const [strength, legacy] of [[5, ""], [20, ""], [45, ""], [20, image]] as const) {
    const saved = { enabled: true, preset: "custom", image: legacy, imageName: "old.png", strength, fit: "contain", hidden: ["custom"] }
    const settings = Schema.decodeUnknownSync(Preferences)(saved)
    const expected = { ...initial, enabled: true, preset: "custom", images: legacy ? [{ id: "custom", name: "old.png", image }] : [], tint: 100 - strength, fit: "contain" as const }
    expect(settings).toEqual(expected)
    expect(wallpaperBackground(settings, "blob:wallpaper")["--wallpaper-filter"]).toContain("brightness(100%)")
    const encoded = Schema.encodeSync(Preferences)(settings)
    expect(encoded).toEqual(expected)
    expect(Schema.decodeUnknownSync(Preferences)(encoded)).toEqual(settings)
    expect(Schema.decodeUnknownSync(StoredPreferences)(saved).images).toEqual(settings.images)
  }
})

test("round-trips animated uploads without changing bytes or selection and rejects duplicate identities", () => {
  const saved = { ...initial, enabled: true, preset: "upload:gif", tint: 42, images: [
    { id: "upload:png", name: "old.png", image: "data:image/png;base64,YWJj" },
    { id: "upload:gif", name: "fish.gif", image: "data:image/gif;base64,R0lGODlh" },
    { id: "upload:apng", name: "fish.apng", image: "data:image/apng;base64,YWJj" },
  ] }
  const restored = Schema.decodeUnknownSync(StoredPreferences)(saved)
  expect(restored).toEqual(saved)
  expect(Schema.decodeUnknownSync(StoredPreferences)(Schema.encodeSync(StoredPreferences)(restored))).toEqual(saved)
  expect(() => Schema.decodeUnknownSync(Preferences)({ ...saved, images: [saved.images[0], saved.images[0]] })).toThrow()
})

test("recovers unrelated persisted fields without dropping legacy or current uploads", () => {
  const image = "data:image/png;base64,YWJj"
  const uploaded = { id: "upload:one", name: "one.png", image }
  for (const changed of [{ tint: 101 }, { brightness: "bad" }, { fit: undefined }, { duration: 0 }, { strength: "bad" }]) {
    const saved = { enabled: true, preset: "custom", image, imageName: "old.png", images: [uploaded], strength: 20, fit: "contain", ...changed }
    const settings = Schema.decodeUnknownSync(StoredPreferences)(saved)
    expect(settings).toMatchObject({ images: [{ id: "custom", name: "old.png", image }, uploaded], enabled: true, preset: "custom" })
    const encoded = Schema.encodeSync(StoredPreferences)(settings)
    expect(encoded).not.toHaveProperty("image")
    expect(Schema.decodeUnknownSync(StoredPreferences)(encoded).images).toEqual(settings.images)
  }
})

test("persists slideshow options at both display-time limits", () => {
  for (const [transition, duration] of [["none", slideshowControls.min], ["fade", slideshowControls.max]] as const) {
    const saved = { ...initial, slideshow: true, duration, transition }
    expect(Schema.decodeUnknownSync(Preferences)(JSON.parse(JSON.stringify(saved)))).toEqual(saved)
  }
})

test("persists independent tint and brightness, including zero tint", () => {
  const settings = { ...initial, enabled: true, tint: 0, brightness: 150 }
  const saved = Schema.decodeUnknownSync(Preferences)(JSON.parse(JSON.stringify(settings)))
  expect(saved).toEqual(settings)
  expect(wallpaperBackground(saved, "blob:wallpaper")).toEqual({
    "--wallpaper-image": 'url("blob:wallpaper")',
    "--wallpaper-fit": "cover",
    "--wallpaper-tint": "color-mix(in srgb, var(--v2-background-bg-base) 0%, transparent)",
    "--wallpaper-filter": "brightness(150%) contrast(85%) saturate(90%)",
  })
  expect(wallpaperBackground({ ...saved, enabled: false }, "blob:wallpaper")["--wallpaper-image"]).toBe("none")
  expect(wallpaperBackground({ ...saved, enabled: false }, "blob:wallpaper")["--wallpaper-filter"]).toBe("none")
  expect(wallpaperBackground(saved, "")["--wallpaper-tint"]).toBe("transparent")
  expect(wallpaperBackground(saved, "")["--wallpaper-filter"]).toBe("none")
})

test.each([
  ["duration", [0, 4, 86401, 5.5, NaN, Infinity, "60"]],
  ["transition", ["spin"]],
  ["tint", [-1, 101, 25.5]],
  ["brightness", [24, 151, 100.5]],
])("rejects invalid %s values on writes", (property, values) => {
  for (const value of values) expect(() => Schema.encodeUnknownSync(Preferences)({ ...initial, [property]: value })).toThrow()
})
