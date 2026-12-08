import { batch, createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { selectedWallpaper, type WallpaperChoice } from "../shared/model"
import type { WallpaperPreferences } from "../shared/preferences"

export function nextWallpaper(
  current: string,
  images: readonly WallpaperChoice[],
): WallpaperChoice | undefined {
  if (images.length === 0) {
    return undefined
  }
  const index = images.findIndex((image) => image.id === current)
  return images[(index + 1) % images.length]
}

export interface WallpaperSlideshow {
  selected: Accessor<WallpaperChoice | undefined>
  reset: () => void
}

// Automatic selections stay in the window, not in the shared preference store.
export function createWallpaperSlideshow(
  settings: Accessor<WallpaperPreferences>,
  images: Accessor<readonly WallpaperChoice[]>,
  ready: Accessor<boolean>,
): WallpaperSlideshow {
  const [automatic, setAutomatic] = createSignal<string | undefined>()
  const [revision, setRevision] = createSignal(0)

  const reset = () => {
    batch(() => {
      setAutomatic(undefined)
      setRevision((value) => value + 1)
    })
  }

  createEffect(
    on(
      () => [settings().enabled, settings().preset, settings().slideshow] as const,
      reset,
      { defer: true },
    ),
  )

  const selected = createMemo(() => {
    const preferences = settings()
    if (!preferences.enabled) {
      return undefined
    }
    const catalogImages = images()
    if (preferences.slideshow) {
      const automaticChoice = catalogImages.find((image) => image.id === automatic())
      return automaticChoice ?? selectedWallpaper(preferences, catalogImages) ?? catalogImages[0]
    }
    return selectedWallpaper(preferences, catalogImages)
  })

  createEffect(() => {
    revision()
    const preferences = settings()
    const current = selected()
    const catalogImages = images()
    if (!preferences.enabled || !preferences.slideshow || !current || catalogImages.length < 2 || !ready()) {
      return
    }
    const timer = setTimeout(() => {
      setAutomatic(nextWallpaper(current.id, images())?.id)
    }, preferences.duration * 1000)
    onCleanup(() => {
      clearTimeout(timer)
    })
  })

  return { selected, reset }
}
