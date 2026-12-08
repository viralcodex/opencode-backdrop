import { Plugin, Store } from "@opencode/plugin/gui"
import en from "./i18n/en"
import { initial, StoredPreferences } from "./preferences"

export const wallpaperPlugin = Plugin.define({
  stores: {
    preferences: Store.global(StoredPreferences, initial),
  },
  i18n: { en },
})

export type WallpaperPluginDefinition = typeof wallpaperPlugin
