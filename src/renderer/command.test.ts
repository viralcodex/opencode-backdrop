import { describe, expect, test } from "bun:test"
import type { Mutable, SelectOptions } from "@opencode/plugin/gui"
import { wallpaperCommand } from "./command"
import { changeWallpaper, wallpaperCatalog, type WallpaperChoice } from "../shared/model"
import { initial } from "../shared/preferences"

const customImage = "data:image/png;base64,aGVsbG8="
const customUpload = { id: "custom", name: "Wallpaper", image: customImage }
const file: WallpaperChoice = { id: "file:example.png", title: "example", version: "1" }

function createPickerWorld(
  choice: string | undefined,
  config: {
    preferences?: Partial<typeof initial>
    refresh?: () => Promise<boolean>
    signal?: AbortSignal
    onSelect?: () => void
    images?: () => readonly WallpaperChoice[]
  } = {},
) {
  const value: Mutable<typeof initial> = {
    ...initial,
    tint: 63,
    fit: "contain",
    ...config.preferences,
    images: (config.preferences?.images ?? []).map((image) => ({ ...image })),
  }
  const before = structuredClone(value)
  const requests: SelectOptions<string>[] = []
  const pages: (string | undefined)[] = []
  const command = wallpaperCommand({
    ctx: {
      t: (key) => key,
      signal: config.signal ?? new AbortController().signal,
      layout: {
        settings: (page) => {
          pages.push(page)
        },
      },
    },
    images: config.images ?? (() => wallpaperCatalog([], value)),
    refresh: config.refresh ?? (() => Promise.resolve(true)),
    current: () => (value.enabled ? value.preset : "off"),
    select: (selected) => {
      changeWallpaper(value, selected)
    },
    open: (options, callbacks) => {
      requests.push(options)
      config.onSelect?.()
      if (choice === "settings") {
        callbacks.onOpenSettings()
      } else if (choice && (choice === "off" || options.options.some((option) => option.value === choice))) {
        callbacks.onSelect(choice)
      }
    },
  })
  return { command, value, before, requests, pages }
}

describe("wallpaper slash picker", () => {
  test.each([undefined, "settings", file.id, "custom"] as const)(
    "picker choice %s preserves saved appearance and opens settings only when requested",
    async (choice) => {
      const selecting = choice === file.id || choice === "custom"
      const uploads = selecting ? [customUpload] : []
      const world = createPickerWorld(choice, {
        preferences: { enabled: false, preset: selecting ? file.id : "", images: uploads },
        images: () => wallpaperCatalog(selecting ? [file] : [], { images: uploads }),
      })
      await world.command.run()
      expect(world.requests[0]?.current).toBe("off")
      expect(world.requests[0]?.options.map((option) => option.value)).toEqual(selecting ? [file.id, "custom"] : [])
      expect(world.value).toEqual(selecting ? { ...world.before, enabled: true, preset: choice } : world.before)
      expect(world.pages).toEqual(choice === "settings" ? ["wallpaper"] : [])
    },
  )

  test("refreshes the live catalog before opening and selects a newly discovered file", async () => {
    const images: WallpaperChoice[] = []
    const world = createPickerWorld("file:example.png", {
      preferences: { enabled: false },
      images: () => wallpaperCatalog(images),
      refresh: () => {
        images.push({ ...file, version: "new" })
        return Promise.resolve(true)
      },
    })
    await world.command.run()
    expect(world.requests[0]?.options.find((option) => option.value === "file:example.png")?.title).toBe("example")
    expect(world.value).toEqual({ ...world.before, preset: "file:example.png", enabled: true })
  })

  test("keeps saved uploads and settings accessible when the folder refresh fails", async () => {
    const world = createPickerWorld("settings", {
      preferences: { images: [customUpload] },
      refresh: () => Promise.resolve(false),
    })
    await world.command.run()
    expect(world.requests[0]?.options.map((option) => option.value)).toEqual(["custom"])
    expect(world.value).toEqual({ ...world.before, enabled: false })
    expect(world.pages).toEqual(["wallpaper"])
  })

  test("displays saved custom upload titles in picker options", async () => {
    const world = createPickerWorld(undefined, {
      preferences: { preset: "custom", images: [{ ...customUpload, name: "My wallpaper.png" }] },
    })
    await world.command.run()
    expect(world.requests[0]?.options.find((option) => option.value === "custom")?.title).toBe("My wallpaper")
  })

  test.each(["before refresh", "during refresh", "during dialog"] as const)(
    "cancellation %s prevents selection changes",
    async (stage) => {
      const controller = new AbortController()
      let refreshes = 0
      if (stage === "before refresh") {
        controller.abort()
      }
      const world = createPickerWorld("settings", {
        signal: controller.signal,
        refresh: () => {
          refreshes++
          if (stage === "during refresh") {
            controller.abort()
          }
          return Promise.resolve(true)
        },
        onSelect: () => {
          if (stage === "during dialog") {
            controller.abort()
          }
        },
      })
      await world.command.run()
      expect(refreshes).toBe(stage === "before refresh" ? 0 : 1)
      expect(world.requests).toHaveLength(stage === "during dialog" ? 1 : 0)
      expect(world.value).toEqual(world.before)
    },
  )
})
