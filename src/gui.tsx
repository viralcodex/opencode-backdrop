import { Command, Plugin, SettingsPage, Store, createKeyed } from "@opencode/plugin/gui"
import { batch, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { Schema } from "effect"
import { wallpaperCommand } from "./renderer/command"
import { Catalog } from "./shared/contract"
import { changeWallpaper, isLiveWallpaper, setWallpaperEnabled, wallpaperCatalog, wallpaperTitle, type WallpaperChoice } from "./shared/model"
import { appearanceKeys, StoredPreferences, initial, wallpaperFadeDuration } from "./shared/preferences"
import { createWallpaperImage, createWallpaperVisibility, type WallpaperReader } from "./renderer/render"
import { imageError, thumbnailBlob } from "./renderer/image"
import { createWallpaperErrorReporter } from "./renderer/errors"
import { createThumbnailCache } from "./renderer/thumbnail-cache"
import { alignWallpaperHeaders } from "./renderer/backdrop"
import { createWallpaperStyles, wallpaperCanvasStyle, wallpaperVariableStyle } from "./renderer/style"
import { WallpaperSettings } from "./renderer/ui/settings"
import { WallpaperPicker } from "./renderer/ui/picker"
import { createWallpaperSlideshow } from "./renderer/slideshow"
import { createWallpaperMedia, videoThumbnailBlob } from "./renderer/media"
import { createWallpaperVisibilityAnimation, fadeWallpaper, wallpaperTransitionStyle } from "./renderer/transition"
import en from "./shared/i18n/en"
import css from "./renderer/ui/settings.css?inline"

export default Plugin.define({
  stores: { preferences: Store.global(StoredPreferences, initial) },
  i18n: { en },
  async main(ctx) {
    const { createCatalog, wallpaperFolder, wallpaperFolderLabel } = await import("./main/catalog")
    const { createWallpaperMediaServer } = await import("./main/media-server")
    ctx.signal.throwIfAborted()
    const folder = ctx.storage.store("folder", { schema: Schema.String, initial: "" })
    let catalog = createCatalog(wallpaperFolder(folder.value || (ctx.options.folder ?? ctx.options.folders)), changed)
    ctx.onCleanup(() => catalog.dispose())
    const media = await createWallpaperMediaServer((request) => catalog.openMedia(request))
    ctx.onCleanup(media.dispose)
    ctx.signal.throwIfAborted()
    let lastError = ""
    const state = () => {
      const value = catalog.state()
      return { ...value, folderLabel: wallpaperFolderLabel(value.folder) }
    }
    function changed() {
      const error = state().error
      if (error && error !== lastError) ctx.log.write("error", "wallpaper folder scan failed", { error })
      lastError = error
      provider.changed()
    }
    const provider = ctx.provide(Catalog, {
      state,
      refresh: () => catalog.refresh(),
      async setFolder(value, caller) {
        caller.signal.throwIfAborted()
        ctx.signal.throwIfAborted()
        const selected = wallpaperFolder(value)
        folder.set(selected)
        catalog.dispose()
        catalog = createCatalog(selected, changed)
        changed()
        return catalog.refresh()
      },
      async read(request, caller) {
        return catalog.read(request, AbortSignal.any([caller.signal, ctx.signal]))
      },
      async source(request, caller) {
        caller.signal.throwIfAborted()
        ctx.signal.throwIfAborted()
        return media.source(request)
      },
    })
    await catalog.refresh()
  },
  setup(ctx) {
    const catalog = ctx.desktop ? ctx.main(Catalog) : undefined
    const report = createWallpaperErrorReporter(ctx.toast)
    const images = createMemo<WallpaperChoice[]>((previous) =>
      wallpaperCatalog(catalog?.state()?.images, ctx.stores.preferences.value, previous),
      [],
    )
    const settings = ctx.stores.preferences
    const slideshow = createWallpaperSlideshow(() => settings.value, images, () =>
      !image.loading && !media.loading && !image.previous && !visibility.fade() && (!!image.url || !!media.url || !!image.error || !!media.error),
    )
    const selected = slideshow.selected
    const select = (choice: string) => batch(() => {
      slideshow.reset()
      settings.update((draft) => { changeWallpaper(draft, choice) })
    })
    const setEnabled = (enabled: boolean) => batch(() => {
      slideshow.reset()
      settings.update((draft) => { setWallpaperEnabled(draft, enabled, images()) })
    })
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
    const [reducedMotion, setReducedMotion] = createSignal(motion.matches)
    const motionChanged = () => setReducedMotion(motion.matches)
    motion.addEventListener("change", motionChanged)
    onCleanup(() => motion.removeEventListener("change", motionChanged))
    const read: WallpaperReader = async (choice, signal) => {
      if (!catalog) throw new Error("image.readError")
      const method = choice.kind ? catalog.source : catalog.read
      return method({ id: choice.id, version: choice.version }, { signal: AbortSignal.any([signal, ctx.signal]) })
    }
    const media = createWallpaperMedia(() => settings.value.enabled && selected()?.kind ? selected() : undefined, read)
    const visibility = createWallpaperVisibility(() => settings.value.enabled, () => !!image.url, reducedMotion)
    const painted = createMemo(() => selected()?.kind ? undefined : settings.value.enabled ? selected() : visibility.enabled() ? image.choice : undefined)
    const image = createWallpaperImage(painted, read, () =>
      settings.value.slideshow && settings.value.transition === "fade" && !reducedMotion()
        ? wallpaperFadeDuration : 0,
    )
    const reportImage = (choice: WallpaperChoice, error: string) => report(
      `image:${choice.id}:${choice.version}`, ctx.t("title"),
      error ? [`${wallpaperTitle(choice, ctx.t)}: ${imageError(error, ctx.t)}`] : [],
    )
    const thumbnails = createThumbnailCache(async (choice, signal) => {
      try {
        const source = choice.poster ? await read({ ...choice.poster, title: choice.title }, signal) : choice.image ?? await read(choice, signal)
        const thumbnail = choice.kind === "video" && !choice.poster ? await videoThumbnailBlob(source, signal) : await thumbnailBlob(source, signal)
        reportImage(choice, "")
        return thumbnail
      } catch (error) {
        if (!signal.aborted && !ctx.signal.aborted) reportImage(choice, error instanceof Error ? error.message : String(error))
        throw error
      }
    }, { signal: ctx.signal })
    onCleanup(thumbnails.dispose)
    createEffect(() => thumbnails.retain(images()))
    createEffect(() => {
      if (ctx.signal.aborted) return
      const state = catalog?.state()
      if (state) report(`folder:${state.folder}`, ctx.t("folders.title"),
        state.error ? state.error.split("\n").map((error) => error.replace(/image\.[A-Za-z]+$/, (key) => ctx.t(key))) : [])
      const choice = selected()
      if (choice && !(choice.kind ? media.loading : image.loading)) reportImage(choice, choice.kind ? media.error : image.error)
      const preferences = ctx.stores.preferences.value
      const missing = preferences.enabled && preferences.preset.startsWith("file:") && state?.ready && !state.error && !choice
      report(`missing:${preferences.preset}`, ctx.t("title"), missing ? [ctx.t("folders.missing")] : [])
      report.retain([
        ...images().map((image) => `image:${image.id}:${image.version}`),
        `folder:${state?.folder ?? ""}`, `missing:${preferences.preset}`, "refresh",
      ])
    })
    const styles = createWallpaperStyles(css, wallpaperCanvasStyle + wallpaperTransitionStyle)
    onCleanup(styles.dispose)
    const variables = createMemo(() => wallpaperVariableStyle({ ...settings.value, enabled: media.url ? settings.value.enabled : visibility.enabled() }, media.url || image.url, !!media.url))
    createEffect(() => styles.update(variables()))
    createKeyed(() => image.url ? { url: image.url, width: image.width, height: image.height, fit: settings.value.fit } : undefined,
      (frame) => onCleanup(alignWallpaperHeaders({ image: frame, fit: frame.fit })),
      { equals: (left, right) => left?.url === right?.url && left?.fit === right?.fit },
    )
    createEffect(() => {
      const previous = image.previous
      if (!previous || reducedMotion() || !settings.value.enabled || !settings.value.slideshow || settings.value.transition === "none") return
      onCleanup(fadeWallpaper(previous, settings.value.fit, image.transition))
    })
    const visibilityAnimation = createWallpaperVisibilityAnimation()
    onCleanup(visibilityAnimation.clear)
    createEffect(() => {
      const fade = visibility.fade()
      if (fade) visibilityAnimation.fade(fade.show, fade.duration)
      else visibilityAnimation.clear()
    })
    ctx.add(SettingsPage, {
      id: "wallpaper",
      icon: "outline-photo",
      get title() {
        return ctx.t("title")
      },
      get entries() {
        return ["enabled", ...(ctx.desktop ? ["folders"] : []), "preset", "slideshow", ...(settings.value.slideshow ? ["transition", "duration"] : []), ...appearanceKeys].map((id) => ({
          id: `wallpaper-${id}`,
          title: ctx.t(`${id}.title`),
          keywords: "wallpaper background image upload fit folder tint brightness contrast slideshow transition fade duration seconds live static animation video preview",
        }))
      },
      render: () => (
        <WallpaperSettings
          images={images}
          selected={selected}
          select={select}
          setEnabled={setEnabled}
          thumbnails={thumbnails}
          read={read}
          folder={() => catalog?.state()?.folderLabel ?? catalog?.state()?.folder ?? ""}
          changeFolder={async (folder, signal) => {
            if (!catalog) throw new Error("Wallpaper folders are unavailable.")
            return catalog.setFolder(folder, { signal: AbortSignal.any([signal, ctx.signal]) })
          }}
        />
      ),
    })
    ctx.add(Command, () => ({
      id: "settings",
      title: ctx.t("title"),
      description: ctx.t("description"),
      keywords: "wallpaper background image",
      run: () => ctx.layout.settings("wallpaper"),
    }))
    ctx.add(Command, () =>
      wallpaperCommand(ctx, images, async () => {
        if (!catalog) return true
        try {
          const refreshed = await catalog.refresh({ signal: ctx.signal })
          if (refreshed) report("refresh", ctx.t("folders.title"), [])
          return refreshed
        } catch (error) {
          if (!ctx.signal.aborted) report("refresh", ctx.t("folders.title"), [String(error)])
          return false
        }
      }, () => settings.value.enabled ? selected()?.id ?? settings.value.preset : "off", select,
      (options, choose) => {
        const live = new Set(images().filter(isLiveWallpaper).map((image) => image.id))
        ctx.dialogs.open((dialog) => <WallpaperPicker
          options={options}
          enabled={() => settings.value.enabled}
          isLive={(choice) => live.has(choice)}
          onToggle={setEnabled}
          onSelect={(value) => { dialog.close(); choose(value) }}
        />)
      }),
    )
  },
})
