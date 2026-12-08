import { Command, SettingsPage, type SetupContext } from "@opencode/plugin/gui"
import { wallpaperCommand } from "./command"
import { createWallpaperController } from "./controller"
import type { WallpaperPluginDefinition } from "../shared/definition"
import { createTranslator, type MessageKey } from "../shared/i18n/en"
import { isLiveWallpaper, WALLPAPER_OFF_ID } from "../shared/model"
import { WallpaperPicker } from "./ui/picker"
import { appearanceKeys } from "../shared/preferences"
import { WallpaperSettings } from "./ui/settings"

const SETTINGS_KEYWORDS =
  "wallpaper background image upload fit folder tint brightness contrast slideshow transition fade duration seconds live static animation video preview"

type SettingsEntryId =
  | "enabled"
  | "folders"
  | "preset"
  | "slideshow"
  | "transition"
  | "duration"
  | (typeof appearanceKeys)[number]

const settingsEntryTitleKeys: Readonly<Record<SettingsEntryId, MessageKey>> = {
  enabled: "enabled.title",
  folders: "folders.title",
  preset: "preset.title",
  slideshow: "slideshow.title",
  transition: "transition.title",
  duration: "duration.title",
  tint: "tint.title",
  brightness: "brightness.title",
}

function buildSettingsEntries(
  desktop: boolean,
  slideshow: boolean,
  t: ReturnType<typeof createTranslator>,
) {
  const ids: SettingsEntryId[] = ["enabled"]
  if (desktop) {
    ids.push("folders")
  }
  ids.push("preset", "slideshow")
  if (slideshow) {
    ids.push("transition", "duration")
  }
  ids.push(...appearanceKeys)
  return ids.map((id) => ({
    id: `wallpaper-${id}`,
    title: t(settingsEntryTitleKeys[id]),
    keywords: SETTINGS_KEYWORDS,
  }))
}

export function setupWindow(ctx: SetupContext<WallpaperPluginDefinition>): void {
  const t = createTranslator(ctx)
  const settings = ctx.stores.preferences
  const controller = createWallpaperController(ctx)

  ctx.add(SettingsPage, {
    id: "wallpaper",
    icon: "outline-photo",
    get title() {
      return t("title")
    },
    get entries() {
      return buildSettingsEntries(Boolean(ctx.desktop), settings.value.slideshow, t)
    },
    render: () => (
      <WallpaperSettings
        images={controller.images}
        selected={controller.selected}
        select={(choice) => {
          controller.select(choice)
        }}
        setEnabled={(enabled) => {
          controller.setEnabled(enabled)
        }}
        thumbnails={controller.thumbnails}
        read={controller.read}
        folder={() => controller.folderLabel()}
        changeFolder={(folder, signal) => controller.changeFolder(folder, signal)}
      />
    ),
  })

  ctx.add(Command, () => ({
    id: "settings",
    title: t("title"),
    description: t("description"),
    keywords: "wallpaper background image",
    run: () => {
      ctx.layout.settings("wallpaper")
    },
  }))

  ctx.add(Command, () =>
    wallpaperCommand({
      ctx,
      images: controller.images,
      refresh: () => controller.refreshCatalog(),
      current: () =>
        settings.value.enabled ? (controller.selected()?.id ?? settings.value.preset) : WALLPAPER_OFF_ID,
      select: (choice) => {
        controller.select(choice)
      },
      open: (options, callbacks) => {
        const liveIds = new Set(controller.images().filter(isLiveWallpaper).map((image) => image.id))
        ctx.dialogs.open((dialog) => (
          <WallpaperPicker
            options={options}
            enabled={() => settings.value.enabled}
            isLive={(choice) => liveIds.has(choice)}
            onToggle={(enabled) => {
              controller.setEnabled(enabled)
            }}
            onSelect={(value) => {
              dialog.close()
              callbacks.onSelect(value)
            }}
            onOpenSettings={() => {
              dialog.close()
              callbacks.onOpenSettings()
            }}
          />
        ))
      },
    }),
  )
}
