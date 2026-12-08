import { createKeyed, type IpcClient, type SetupContext } from "@opencode/plugin/gui"
import { batch, createEffect, createMemo, createRenderEffect, createSignal, onCleanup, type Accessor } from "solid-js"
import { alignWallpaperHeaders } from "./backdrop"
import { Catalog } from "../shared/contract"
import type { WallpaperPluginDefinition } from "../shared/definition"
import { createWallpaperErrorReporter, type WallpaperErrorReporter } from "./errors"
import { createTranslator, type Translator } from "../shared/i18n/en"
import { thumbnailBlob } from "./image"
import { createWallpaperMedia, videoThumbnailBlob, type WallpaperMediaState } from "./media"
import {
  changeWallpaper,
  isFileWallpaperId,
  setWallpaperEnabled,
  wallpaperCatalog,
  wallpaperTitle,
  type WallpaperChoice,
} from "../shared/model"
import { wallpaperFadeDuration, type WallpaperPreferences } from "../shared/preferences"
import {
  createWallpaperImage,
  createWallpaperVisibility,
  type WallpaperImageState,
  type WallpaperReader,
  type WallpaperVisibility,
} from "./render"
import css from "./ui/settings.css?inline"
import { createWallpaperSlideshow } from "./slideshow"
import { createWallpaperStyles, wallpaperCanvasStyle, wallpaperVariableStyle } from "./style"
import { createThumbnailCache, type ThumbnailCache } from "./thumbnail-cache"
import { createWallpaperVisibilityAnimation, fadeWallpaper, wallpaperTransitionStyle } from "./transition"
import { formatCatalogErrorLine, formatWallpaperError, WallpaperError } from "../shared/wallpaper-error"

export type CatalogClient = IpcClient<typeof Catalog.spec>

export interface WallpaperController {
  images: Accessor<readonly WallpaperChoice[]>
  selected: Accessor<WallpaperChoice | undefined>
  thumbnails: ThumbnailCache
  read: WallpaperReader
  report: WallpaperErrorReporter
  select(choice: string): void
  setEnabled(enabled: boolean): void
  folderLabel(): string
  refreshCatalog(): Promise<boolean>
  changeFolder(folder: string, signal: AbortSignal): Promise<boolean>
}

function createReducedMotionSignal(): Accessor<boolean> {
  const query = window.matchMedia("(prefers-reduced-motion: reduce)")
  const [reduced, setReduced] = createSignal(query.matches)
  const onChange = () => {
    setReduced(query.matches)
  }
  query.addEventListener("change", onChange)
  onCleanup(() => {
    query.removeEventListener("change", onChange)
  })
  return reduced
}

function createWallpaperReader(catalog: CatalogClient | undefined, pluginSignal: AbortSignal): WallpaperReader {
  return async (choice, signal) => {
    if (!catalog) {
      throw new WallpaperError("image.readError")
    }
    const callOptions = { signal: AbortSignal.any([signal, pluginSignal]) }
    const request = { id: choice.id, version: choice.version }
    if (choice.kind) {
      return catalog.source(request, callOptions)
    }
    return catalog.read(request, callOptions)
  }
}

async function loadThumbnail(choice: WallpaperChoice, read: WallpaperReader, signal: AbortSignal) {
  if (choice.poster) {
    const posterChoice: WallpaperChoice = {
      id: choice.poster.id,
      version: choice.poster.version,
      title: choice.title,
    }
    const source = await read(posterChoice, signal)
    return thumbnailBlob(source, signal)
  }
  const source = choice.image ?? (await read(choice, signal))
  if (choice.kind === "video") {
    return videoThumbnailBlob(source, signal)
  }
  return thumbnailBlob(source, signal)
}

function reportChoiceError(options: {
  report: WallpaperErrorReporter
  channel: "active" | "thumb"
  choice: WallpaperChoice
  error: unknown
  t: Translator
}): void {
  const { report, channel, choice, error, t } = options
  const source = `${channel}:${choice.id}:${choice.version}`
  if (!error) {
    report(source, t("title"), [])
    return
  }
  const message = `${wallpaperTitle(choice, t)}: ${formatWallpaperError(error, t)}`
  report(source, t("title"), [message])
}

function attachPresentationEffects(options: {
  settings: Accessor<WallpaperPreferences>
  image: WallpaperImageState
  media: WallpaperMediaState
  visibility: WallpaperVisibility
  reducedMotion: Accessor<boolean>
}): void {
  const { settings, image, media, visibility, reducedMotion } = options
  const styles = createWallpaperStyles(css, wallpaperCanvasStyle + wallpaperTransitionStyle)
  onCleanup(() => {
    styles.dispose()
  })

  const variables = createMemo(() => {
    const hasMedia = media.url.length > 0
    const activeUrl = hasMedia ? media.url : image.url
    const visible = hasMedia ? settings().enabled : visibility.enabled()
    return wallpaperVariableStyle({ ...settings(), enabled: visible }, activeUrl, hasMedia)
  })

  createEffect(() => {
    styles.update(variables())
  })

  createKeyed(
    () => (image.url ? { url: image.url, width: image.width, height: image.height, fit: settings().fit } : undefined),
    (frame) => {
      onCleanup(alignWallpaperHeaders({ image: frame, fit: frame.fit }))
    },
    { equals: (left, right) => left.url === right.url && left.fit === right.fit },
  )

  createEffect(() => {
    const previous = image.previous
    const preferences = settings()
    if (!previous || !preferences.enabled || !preferences.slideshow || preferences.transition === "none") {
      return
    }
    onCleanup(fadeWallpaper(previous, preferences.fit, image.transition, reducedMotion()))
  })

  const visibilityAnimation = createWallpaperVisibilityAnimation()
  onCleanup(() => {
    visibilityAnimation.clear()
  })
  createEffect(() => {
    const fade = visibility.fade()
    if (fade) {
      visibilityAnimation.fade(fade.show, fade.duration)
    } else {
      visibilityAnimation.clear()
    }
  })
}

function isSelectedFileMissing(
  preferences: WallpaperPreferences,
  state: typeof Catalog.spec.state.Type | undefined,
  choice: WallpaperChoice | undefined,
): boolean {
  if (!preferences.enabled || !isFileWallpaperId(preferences.preset)) {
    return false
  }
  return Boolean(state?.ready) && !state?.folderError && !choice
}

function reportActiveSelectionError(options: {
  choice: WallpaperChoice | undefined
  image: WallpaperImageState
  media: WallpaperMediaState
  report: WallpaperErrorReporter
  t: Translator
}): void {
  const { choice, image, media, report, t } = options
  if (!choice) {
    return
  }
  const loading = choice.kind ? media.loading : image.loading
  if (!loading) {
    reportChoiceError({ report, channel: "active", choice, error: choice.kind ? media.error : image.error, t })
  }
}

function syncCatalogAndSelectionErrors(options: {
  catalog: CatalogClient | undefined
  preferences: WallpaperPreferences
  images: readonly WallpaperChoice[]
  choice: WallpaperChoice | undefined
  image: WallpaperImageState
  media: WallpaperMediaState
  report: WallpaperErrorReporter
  t: Translator
}): void {
  const { catalog, preferences, images, choice, image, media, report, t } = options
  const state = catalog?.state()
  if (state) {
    const folderLines = state.error ? state.error.split("\n").map((line) => formatCatalogErrorLine(line, t)) : []
    report(`folder:${state.folder}`, t("folders.title"), folderLines)
  }
  reportActiveSelectionError({ choice, image, media, report, t })
  const missing = isSelectedFileMissing(preferences, state, choice)
  report(`missing:${preferences.preset}`, t("title"), missing ? [t("folders.missing")] : [])
  report.retain([
    ...images.flatMap((entry) => [`active:${entry.id}:${entry.version}`, `thumb:${entry.id}:${entry.version}`]),
    `folder:${state?.folder ?? ""}`,
    `missing:${preferences.preset}`,
    "refresh",
  ])
}

function createWallpaperThumbnails(options: {
  read: WallpaperReader
  report: WallpaperErrorReporter
  t: Translator
  signal: AbortSignal
  images: Accessor<readonly WallpaperChoice[]>
}): ThumbnailCache {
  const { read, report, t, signal, images } = options
  const thumbnails = createThumbnailCache(
    async (choice, loadSignal) => {
      try {
        const result = await loadThumbnail(choice, read, loadSignal)
        reportChoiceError({ report, channel: "thumb", choice, error: "", t })
        return result
      } catch (error) {
        if (!loadSignal.aborted && !signal.aborted) {
          reportChoiceError({ report, channel: "thumb", choice, error, t })
        }
        throw error
      }
    },
    { signal },
  )
  onCleanup(() => {
    thumbnails.dispose()
  })
  createEffect(() => {
    thumbnails.retain(images())
  })
  return thumbnails
}

function createControllerActions(options: {
  ctx: SetupContext<WallpaperPluginDefinition>
  catalog: CatalogClient | undefined
  images: Accessor<readonly WallpaperChoice[]>
  resetSlideshow: () => void
  report: WallpaperErrorReporter
  t: Translator
}) {
  const { ctx, catalog, images, resetSlideshow, report, t } = options
  const settings = ctx.stores.preferences
  return {
    select(choice: string): void {
      batch(() => {
        resetSlideshow()
        settings.update((draft) => {
          changeWallpaper(draft, choice)
        })
      })
    },
    setEnabled(enabled: boolean): void {
      const currentImages = images()
      batch(() => {
        resetSlideshow()
        settings.update((draft) => {
          setWallpaperEnabled(draft, enabled, currentImages)
        })
      })
    },
    folderLabel: () => catalog?.state()?.folderLabel ?? catalog?.state()?.folder ?? "",
    async refreshCatalog(): Promise<boolean> {
      if (!catalog) {
        return true
      }
      try {
        const refreshed = await catalog.refresh({ signal: ctx.signal })
        if (refreshed) {
          report("refresh", t("folders.title"), [])
        }
        return refreshed
      } catch (error) {
        if (!ctx.signal.aborted) {
          report("refresh", t("folders.title"), [formatWallpaperError(error, t, "folders.changeError")])
        }
        return false
      }
    },
    async changeFolder(folder: string, signal: AbortSignal): Promise<boolean> {
      if (!catalog) {
        throw new WallpaperError("folders.unavailable")
      }
      return catalog.setFolder(folder, { signal: AbortSignal.any([signal, ctx.signal]) })
    },
  }
}

export function createWallpaperController(ctx: SetupContext<WallpaperPluginDefinition>): WallpaperController {
  const t = createTranslator(ctx)
  const catalog = ctx.desktop ? ctx.main(Catalog) : undefined
  const report = createWallpaperErrorReporter(ctx.toast)
  const settings = ctx.stores.preferences
  const reducedMotion = createReducedMotionSignal()
  const read = createWallpaperReader(catalog, ctx.signal)
  const images = createMemo<WallpaperChoice[]>(
    (previous) => wallpaperCatalog(catalog?.state()?.images, settings.value, previous),
    [],
  )

  const [slideshowReady, setSlideshowReady] = createSignal(false)
  const [hasLoadedImage, setHasLoadedImage] = createSignal(false)
  const slideshow = createWallpaperSlideshow(() => settings.value, images, slideshowReady)
  const selected = slideshow.selected

  const media = createWallpaperMedia(() => {
    const choice = selected()
    return settings.value.enabled && choice?.kind ? choice : undefined
  }, read)
  const visibility = createWallpaperVisibility(() => settings.value.enabled, hasLoadedImage, reducedMotion)
  const image = createWallpaperImage(
    () => {
      const choice = selected()
      return settings.value.enabled && choice && !choice.kind ? choice : undefined
    },
    read,
    {
      transition: () =>
        settings.value.slideshow && settings.value.transition === "fade" && !reducedMotion()
          ? wallpaperFadeDuration
          : 0,
      holdWhile: () => !settings.value.enabled && visibility.enabled(),
    },
  )

  createRenderEffect(() => {
    setHasLoadedImage(image.url.length > 0)
  })
  createEffect(() => {
    const idle = !image.loading && !media.loading && !image.previous && !visibility.fade()
    setSlideshowReady(idle && Boolean(image.url || media.url || image.error || media.error))
  })

  const thumbnails = createWallpaperThumbnails({ read, report, t, signal: ctx.signal, images })
  createEffect(() => {
    if (!ctx.signal.aborted) {
      syncCatalogAndSelectionErrors({
        catalog,
        preferences: settings.value,
        images: images(),
        choice: selected(),
        image,
        media,
        report,
        t,
      })
    }
  })
  attachPresentationEffects({ settings: () => settings.value, image, media, visibility, reducedMotion })

  return {
    images,
    selected,
    thumbnails,
    read,
    report,
    ...createControllerActions({ ctx, catalog, images, resetSlideshow: slideshow.reset, report, t }),
  }
}
