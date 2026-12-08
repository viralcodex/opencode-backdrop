import type { Command, Context, SelectOptions } from "@opencode/plugin/gui"
import { createTranslator } from "../shared/i18n/en"
import { wallpaperTitle, type WallpaperChoice } from "../shared/model"

export interface WallpaperPickerCallbacks {
  onSelect(choice: string): void
  onOpenSettings(): void
}

export interface WallpaperCommandOptions {
  ctx: Pick<Context, "t" | "signal"> & {
    layout: Pick<Context["layout"], "settings">
  }
  images: () => readonly WallpaperChoice[]
  refresh: () => Promise<boolean>
  current: () => string
  select: (choice: string) => void
  open: (options: SelectOptions<string>, callbacks: WallpaperPickerCallbacks) => void
}

export function wallpaperCommand(options: WallpaperCommandOptions): Command {
  const { ctx, images, refresh, current, select, open } = options
  const t = createTranslator(ctx)
  const isAborted = () => ctx.signal.aborted
  return {
    id: "choose",
    title: t("picker.title"),
    description: t("picker.description"),
    keywords: "wallpaper background image",
    slash: { name: "wallpaper" },
    async run() {
      if (isAborted()) {
        return
      }
      await refresh()
      if (isAborted()) {
        return
      }
      open(
        {
          title: t("picker.title"),
          placeholder: t("picker.search"),
          current: current(),
          options: images().map((preset) => ({
            title: wallpaperTitle(preset, t),
            value: preset.id,
          })),
        },
        {
          onSelect(choice) {
            if (!isAborted()) {
              select(choice)
            }
          },
          onOpenSettings() {
            if (!isAborted()) {
              ctx.layout.settings("wallpaper")
            }
          },
        },
      )
    },
  }
}
