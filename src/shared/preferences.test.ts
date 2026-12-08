import { expect, test } from "bun:test"
import { Schema } from "effect"
import {
  canAddUpload,
  initial,
  isValidDuration,
  maxTotalUploadedBytes,
  maxUploadedImages,
  Preferences,
  slideshowControls,
  StoredPreferences,
  uploadedImagesByteSize,
} from "./preferences"

test("starts with wallpaper off and no selection while retaining unknown selections from old saves", () => {
  expect(Schema.decodeUnknownSync(Preferences)(initial)).toMatchObject({ enabled: false, preset: "", images: [] })
  const saved = { ...initial, enabled: true, preset: "legacy-selection" }
  expect(Schema.decodeUnknownSync(Preferences)(saved)).toEqual(saved)
})

test("migrates legacy uploads and strength once, writing only canonical fields", () => {
  const image = "data:image/png;base64,YWJj"
  for (const [strength, legacy] of [
    [5, ""],
    [20, ""],
    [45, ""],
    [20, image],
  ] as const) {
    const saved = {
      enabled: true,
      preset: "custom",
      image: legacy,
      imageName: "old.png",
      strength,
      fit: "contain",
      hidden: ["custom"],
    }
    const settings = Schema.decodeUnknownSync(Preferences)(saved)
    const expected = {
      ...initial,
      enabled: true,
      preset: "custom",
      images: legacy ? [{ id: "custom", name: "old.png", image }] : [],
      tint: 100 - strength,
      fit: "contain" as const,
    }
    expect(settings).toEqual(expected)
    const encoded = Schema.encodeSync(Preferences)(settings)
    expect(encoded).toEqual(expected)
    expect(Schema.decodeUnknownSync(Preferences)(encoded)).toEqual(settings)
    expect(Schema.decodeUnknownSync(StoredPreferences)(saved).images).toEqual(settings.images)
  }
})

test("round-trips animated uploads without changing bytes or selection and rejects duplicate identities", () => {
  const firstUpload = { id: "upload:png", name: "old.png", image: "data:image/png;base64,YWJj" }
  const saved = {
    ...initial,
    enabled: true,
    preset: "upload:gif",
    tint: 42,
    images: [
      firstUpload,
      { id: "upload:gif", name: "fish.gif", image: "data:image/gif;base64,R0lGODlh" },
      { id: "upload:apng", name: "fish.apng", image: "data:image/apng;base64,YWJj" },
    ],
  }
  const restored = Schema.decodeUnknownSync(StoredPreferences)(saved)
  expect(restored).toEqual(saved)
  expect(Schema.decodeUnknownSync(StoredPreferences)(Schema.encodeSync(StoredPreferences)(restored))).toEqual(saved)
  expect(() => Schema.decodeUnknownSync(Preferences)({ ...saved, images: [firstUpload, firstUpload] })).toThrow()
})

test("recovers unrelated persisted fields and preserves valid uploads when one upload record is corrupt", () => {
  const image = "data:image/png;base64,YWJj"
  const uploaded = { id: "upload:one", name: "one.png", image }
  const second = { id: "upload:two", name: "two.png", image: "data:image/png;base64,ZGVm" }
  for (const changed of [
    { tint: 101 },
    { brightness: "bad" },
    { fit: undefined },
    { duration: 0 },
    { strength: "bad" },
    {
      images: [
        uploaded,
        { id: "invalid-prefix", name: "broken.png", image: "https://example.com/bad.png" },
        { id: "upload:one", name: "duplicate.png", image: "data:image/png;base64,MTIz" },
        second,
      ],
    },
  ]) {
    const saved = {
      enabled: true,
      preset: "custom",
      image,
      imageName: "old.png",
      images: [uploaded],
      strength: 20,
      fit: "contain",
      ...changed,
    }
    const settings = Schema.decodeUnknownSync(StoredPreferences)(saved)
    expect(settings.enabled).toBe(true)
    expect(settings.preset).toBe("custom")
    expect(settings.images).toContainEqual({ id: "custom", name: "old.png", image })
    expect(settings.images).toContainEqual(uploaded)
    if ("images" in changed) {
      expect(settings.images).toEqual([{ id: "custom", name: "old.png", image }, uploaded, second])
    }
    const encoded = Schema.encodeSync(StoredPreferences)(settings)
    expect(encoded).not.toHaveProperty("image")
    expect(Schema.decodeUnknownSync(StoredPreferences)(encoded).images).toEqual(settings.images)
  }
})

test("persists slideshow options at both display-time limits and validates duration bounds", () => {
  expect(isValidDuration(slideshowControls.min)).toBe(true)
  expect(isValidDuration(slideshowControls.max)).toBe(true)
  expect(isValidDuration(slideshowControls.min - 1)).toBe(false)
  expect(isValidDuration(slideshowControls.max + 1)).toBe(false)
  expect(isValidDuration(10.5)).toBe(false)
  expect(isValidDuration(Number.NaN)).toBe(false)

  for (const [transition, duration] of [
    ["none", slideshowControls.min],
    ["fade", slideshowControls.max],
  ] as const) {
    const saved = { ...initial, slideshow: true, duration, transition }
    expect(Schema.decodeUnknownSync(Preferences)(JSON.parse(JSON.stringify(saved)))).toEqual(saved)
  }
})

test("persists independent tint and brightness, including zero tint", () => {
  const settings = { ...initial, enabled: true, tint: 0, brightness: 150 }
  const saved = Schema.decodeUnknownSync(Preferences)(JSON.parse(JSON.stringify(settings)))
  expect(saved).toEqual(settings)
})

test("preserves existing upgrades with large upload collections while canAddUpload enforces new-upload budgets", () => {
  const image = "data:image/png;base64,YWJj"
  const uploads = Array.from({ length: maxUploadedImages + 3 }, (_, index) => ({
    id: `upload:${index}`,
    name: `item-${index}.png`,
    image,
  }))
  const restored = Schema.decodeUnknownSync(StoredPreferences)({
    ...initial,
    enabled: true,
    preset: `upload:${maxUploadedImages + 2}`,
    images: uploads,
  })
  // Upgrading users must never silently lose previously saved uploads on decode or re-save.
  expect(restored.images).toHaveLength(maxUploadedImages + 3)
  expect(Schema.encodeSync(Preferences)(restored).images).toHaveLength(maxUploadedImages + 3)

  const eightMiB = `data:image/png;base64,${Buffer.alloc(8 * 1024 * 1024).toString("base64")}`
  const fourHuge = Array.from({ length: Math.floor(maxTotalUploadedBytes / (8 * 1024 * 1024)) }, (_, index) => ({
    id: `upload:huge-${index}`,
    name: `huge-${index}.png`,
    image: eightMiB,
  }))
  expect(uploadedImagesByteSize(fourHuge)).toBe(maxTotalUploadedBytes)
  expect(canAddUpload(fourHuge, image)).toBe(false)
  expect(canAddUpload(uploads.slice(0, maxUploadedImages), image)).toBe(false)
  expect(canAddUpload([], image)).toBe(true)
})

test.each([
  ["duration", [0, 4, 86401, 5.5, Number.NaN, Number.POSITIVE_INFINITY, "60"]],
  ["transition", ["spin"]],
  ["tint", [-1, 101, 25.5]],
  ["brightness", [24, 151, 100.5]],
] as const)("rejects invalid %s values on writes", (property, values) => {
  for (const value of values) {
    expect(() => Schema.encodeUnknownSync(Preferences)({ ...initial, [property]: value })).toThrow()
  }
})
