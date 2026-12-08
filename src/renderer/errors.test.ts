import { expect, test } from "bun:test"
import type { ToastOptions } from "@opencode/plugin/gui"
import { createWallpaperErrorReporter } from "./errors"

test("deduplicates errors until recovery, source removal, or an image version change", () => {
  const shown: ToastOptions[] = []
  const report = createWallpaperErrorReporter({
    show(options) {
      shown.push(options)
      return { dismiss: () => undefined }
    },
  })

  report("folder", "Wallpaper folder", ["example.jpg: too large", "other.png: empty"])
  report("folder", "Wallpaper folder", ["other.png: empty", "example.jpg: too large"])
  expect(shown).toEqual([
    {
      variant: "error",
      icon: "outline-photo",
      title: "Wallpaper folder",
      description: "example.jpg: too large\n\nother.png: empty",
    },
  ])

  report("folder", "Wallpaper folder", ["example.jpg: too large", "new.webp: unreadable"])
  expect(shown[1]?.description).toBe("new.webp: unreadable")
  expect(shown).toHaveLength(2)

  report("folder", "Wallpaper folder", [])
  report("folder", "Wallpaper folder", ["example.jpg: too large"])
  expect(shown[2]?.description).toBe("example.jpg: too large")

  shown.length = 0
  report("old", "Wallpapers", ["Unreadable image"])
  report.retain(["current"])
  report("old", "Wallpapers", ["Unreadable image"])
  expect(shown).toHaveLength(2)

  shown.length = 0
  report("active:example:1", "Wallpapers", ["Unreadable image", "Unreadable image", ""])
  report("active:example:1", "Wallpapers", ["Unreadable image"])
  expect(shown).toHaveLength(1)

  // Clearing a thumbnail channel must not reset the active channel's deduplication state.
  report("thumb:example:1", "Wallpapers", [])
  report("active:example:1", "Wallpapers", ["Unreadable image"])
  expect(shown).toHaveLength(1)

  report("active:example:2", "Wallpapers", ["Unreadable image"])
  expect(shown).toHaveLength(2)
})
