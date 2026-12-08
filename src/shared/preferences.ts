import { Effect, Option, Schema, SchemaGetter } from "effect"
import { slideshowMaxSeconds, slideshowMinSeconds } from "./contract"
import { base64Size, imageBytes, StoredImage } from "./image-codec"
import { LEGACY_CUSTOM_ID, UPLOAD_ID_PATTERN } from "./wallpaper-id"

export const appearanceControls = {
  tint: { min: 0, max: 100, initial: 80 },
  brightness: { min: 25, max: 150, initial: 100 },
} as const

export type AppearanceKey = keyof typeof appearanceControls
export const appearanceKeys: readonly AppearanceKey[] = ["tint", "brightness"]

export const slideshowControls = {
  min: slideshowMinSeconds,
  max: slideshowMaxSeconds,
  duration: 60,
  transition: "fade",
} as const

export const wallpaperFadeDuration = 800
export const maxUploadedImages = 32
export const maxTotalUploadedBytes = 32 * 1024 * 1024
export type WallpaperTransition = "none" | "fade"
export type WallpaperFit = "cover" | "contain"

export function isValidDuration(value: number): boolean {
  return Number.isInteger(value) && value >= slideshowControls.min && value <= slideshowControls.max
}

const UploadedImage = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(UPLOAD_ID_PATTERN)),
  name: Schema.String.check(Schema.isMinLength(1)),
  image: StoredImage.check(Schema.isMinLength(1)),
})

export type UploadedWallpaper = typeof UploadedImage.Type

const decodeUploadedImage = Schema.decodeUnknownOption(UploadedImage)

export function uploadedImagesByteSize(images: readonly Pick<UploadedWallpaper, "image">[]): number {
  let total = 0
  for (const item of images) {
    total += base64Size(imageBytes(item.image))
  }
  return total
}

// Enforced on new uploads so existing users upgrading from earlier versions never lose saved wallpapers.
export function canAddUpload(
  existing: readonly Pick<UploadedWallpaper, "image">[],
  nextImageDataUrl: string,
): boolean {
  if (existing.length >= maxUploadedImages) {
    return false
  }
  return uploadedImagesByteSize(existing) + base64Size(imageBytes(nextImageDataUrl)) <= maxTotalUploadedBytes
}

const UniqueUploadedImages = Schema.Array(UploadedImage).check(
  Schema.makeFilter((images) => new Set(images.map((image) => image.id)).size === images.length),
)

const fields = {
  enabled: Schema.Boolean,
  preset: Schema.String,
  images: UniqueUploadedImages,
  tint: Schema.Int.check(
    Schema.isBetween({ minimum: appearanceControls.tint.min, maximum: appearanceControls.tint.max }),
  ),
  brightness: Schema.Int.check(
    Schema.isBetween({ minimum: appearanceControls.brightness.min, maximum: appearanceControls.brightness.max }),
  ),
  fit: Schema.Literals(["cover", "contain"]),
  slideshow: Schema.Boolean,
  duration: Schema.Int.check(
    Schema.isBetween({ minimum: slideshowControls.min, maximum: slideshowControls.max }),
  ),
  transition: Schema.Literals(["none", "fade"]),
}

const SavedPreferences = Schema.Struct({
  ...fields,
  images: Schema.optional(UniqueUploadedImages),
  tint: Schema.optional(fields.tint),
  brightness: Schema.optional(fields.brightness),
  slideshow: Schema.optional(fields.slideshow),
  duration: Schema.optional(fields.duration),
  transition: Schema.optional(fields.transition),
  image: Schema.optional(StoredImage),
  imageName: Schema.optional(Schema.String),
  strength: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 45 }))),
  hidden: Schema.optional(Schema.Array(Schema.String)),
})

function normalizeSavedUploads(saved: typeof SavedPreferences.Type): readonly UploadedWallpaper[] {
  const existing = saved.images ?? []
  if (saved.image && !existing.some((image) => image.id === LEGACY_CUSTOM_ID)) {
    return [{ id: LEGACY_CUSTOM_ID, name: saved.imageName || "Wallpaper", image: saved.image }, ...existing]
  }
  return existing
}

export const Preferences = SavedPreferences.pipe(
  Schema.decodeTo(Schema.Struct(fields), {
    decode: SchemaGetter.transform((saved) => {
      const fallbackTint = saved.strength === undefined ? appearanceControls.tint.initial : 100 - saved.strength
      return {
        enabled: saved.enabled,
        preset: saved.preset,
        fit: saved.fit,
        images: normalizeSavedUploads(saved),
        tint: saved.tint ?? fallbackTint,
        brightness: saved.brightness ?? appearanceControls.brightness.initial,
        slideshow: saved.slideshow ?? false,
        duration: saved.duration ?? slideshowControls.duration,
        transition: saved.transition ?? slideshowControls.transition,
      }
    }),
    encode: SchemaGetter.transform((settings) => settings),
  }),
)

export type WallpaperPreferences = typeof Preferences.Type

export const initial: WallpaperPreferences = {
  enabled: false,
  preset: "",
  images: [],
  tint: appearanceControls.tint.initial,
  brightness: appearanceControls.brightness.initial,
  fit: "cover",
  slideshow: false,
  duration: slideshowControls.duration,
  transition: slideshowControls.transition,
}

function recover<S extends Schema.Constraint>(schema: S, value: S["Type"]) {
  const defaulted = Schema.withDecodingDefaultType<S>(Effect.succeed(value))(schema)
  return defaulted.pipe(Schema.catchDecoding<typeof defaulted>(() => Effect.succeed(Option.some(value))))
}

function recoverUploadedImages(value: unknown): readonly UploadedWallpaper[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const seenIds = new Set<string>()
  const valid: UploadedWallpaper[] = []
  for (const item of value) {
    const parsed = decodeUploadedImage(item)
    if (Option.isNone(parsed) || seenIds.has(parsed.value.id)) {
      continue
    }
    seenIds.add(parsed.value.id)
    valid.push(parsed.value)
  }
  return valid
}

const RecoveredImages = Schema.optional(Schema.Unknown).pipe(
  Schema.decodeTo(SavedPreferences.fields.images, {
    decode: SchemaGetter.transform((value) => recoverUploadedImages(value)),
    encode: SchemaGetter.transform((value) => value),
  }),
)

export const StoredPreferences = Schema.Struct({
  enabled: recover(fields.enabled, initial.enabled),
  preset: recover(fields.preset, initial.preset),
  fit: recover(fields.fit, initial.fit),
  images: RecoveredImages,
  tint: recover(SavedPreferences.fields.tint, undefined),
  brightness: recover(SavedPreferences.fields.brightness, undefined),
  slideshow: recover(SavedPreferences.fields.slideshow, undefined),
  duration: recover(SavedPreferences.fields.duration, undefined),
  transition: recover(SavedPreferences.fields.transition, undefined),
  image: recover(SavedPreferences.fields.image, undefined),
  imageName: recover(SavedPreferences.fields.imageName, undefined),
  strength: recover(SavedPreferences.fields.strength, undefined),
}).pipe(Schema.decodeTo(Preferences))
