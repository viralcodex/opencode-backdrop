import { createMemo, createRenderEffect, createSignal, createUniqueId, For, on, onCleanup, onMount, Show, type Accessor } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type definition from "./gui"
import { canRemoveWallpaper, changeWallpaper, checkWallpaperDuplicate, filterWallpapers, isLiveWallpaper, removeWallpaper, wallpaperTitle, type WallpaperChoice, type WallpaperFilter } from "./model"
import { uploadImage } from "./image"
import { appearanceControls, appearanceKeys, slideshowControls, wallpaperAppearance, type WallpaperTransition } from "./preferences"
import type { ThumbnailCache } from "./thumbnail-cache"
import { WallpaperThumbnail } from "./thumbnail"
import { WallpaperGalleryToggle } from "./gallery-toggle"
import { WallpaperLiveIcon } from "./live-icon"
import type { WallpaperReader } from "./render"

export function WallpaperSettings(props: {
  images: Accessor<readonly WallpaperChoice[]>
  selected: Accessor<WallpaperChoice | undefined>
  select: (choice: string) => void
  setEnabled: (enabled: boolean) => void
  thumbnails: ThumbnailCache
  read: WallpaperReader
  folder: Accessor<string>
  changeFolder: (folder: string, signal: AbortSignal) => Promise<boolean>
}) {
  const ctx = usePlugin<typeof definition>()
  const settings = ctx.stores.preferences
  const [request, setRequest] = createSignal<AbortController>()
  const [folderRequest, setFolderRequest] = createSignal<AbortController>()
  const [expanded, setExpanded] = createSignal(false)
  const [columns, setColumns] = createSignal(1)
  const [filter, setFilter] = createSignal<WallpaperFilter>("all")
  const [hovered, setHovered] = createSignal<string>()
  const [focused, setFocused] = createSignal<string>()
  const preview = () => hovered() ?? focused()
  const galleryId = createUniqueId()
  let gallery!: HTMLDivElement
  let fileInput!: HTMLInputElement
  const appearance = createMemo(() => wallpaperAppearance(settings.value))
  const limit = () => columns() * 2 - 1
  const filtered = createMemo(() => filterWallpapers(props.images(), filter()))
  const visibleImages = createMemo(() => expanded() ? filtered() : filtered().slice(0, limit()))
  onMount(() => {
    const measure = () => {
      const tracks = getComputedStyle(gallery).gridTemplateColumns
      setColumns(tracks === "none" ? 1 : tracks.trim().split(/\s+/).length)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(gallery)
    measure()
    onCleanup(() => observer.disconnect())
  })
  const cancelUpload = () => { request()?.abort(); setRequest(undefined) }
  onCleanup(() => { cancelUpload(); folderRequest()?.abort() })
  createRenderEffect(on(() => [settings.value.enabled, settings.value.preset], cancelUpload, { defer: true }))

  function select(choice: string) {
    cancelUpload()
    props.select(choice)
  }

  async function upload(file: File) {
    cancelUpload()
    const controller = new AbortController()
    setRequest(controller)
    const signal = AbortSignal.any([controller.signal, ctx.signal])
    try {
      checkWallpaperDuplicate({ name: file.name }, settings.value, props.images())
      const source = await uploadImage(file, signal)
      if (signal.aborted) return
      checkWallpaperDuplicate({ name: file.name, image: source }, settings.value, props.images())
      settings.update((draft) => {
        const id = `upload:${crypto.randomUUID()}`
        draft.images.push({ id, name: file.name, image: source })
        changeWallpaper(draft, id)
      })
    } catch (error) {
      if (signal.aborted) return
      const message = error instanceof Error && error.message.startsWith("image.") ? ctx.t(error.message) : ctx.t("image.readError")
      ctx.toast.show({ variant: "error", title: ctx.t("title"), description: message })
    } finally {
      if (request() === controller) setRequest(undefined)
    }
  }

  async function chooseFolder() {
    if (!ctx.desktop || folderRequest()) return
    const controller = new AbortController()
    setFolderRequest(controller)
    const signal = AbortSignal.any([controller.signal, ctx.signal])
    try {
      const [folder] = await ctx.desktop.pick({ directory: true, title: ctx.t("folders.choose") })
      if (!folder || signal.aborted) return
      cancelUpload()
      await props.changeFolder(folder, signal)
    } catch (error) {
      if (!signal.aborted) ctx.toast.show({ variant: "error", title: ctx.t("folders.changeError"), description: String(error) })
    } finally {
      if (folderRequest() === controller) setFolderRequest(undefined)
    }
  }

  return (
    <ctx.ui.SettingsLayout title={ctx.t("title")} description={ctx.t("description")}>
      <div class="opencode-wallpaper-settings">
        <ctx.ui.SettingsSection>
          <ctx.ui.SettingsRow
            id="wallpaper-enabled"
            title={ctx.t("enabled.title")}
          >
            <ctx.ui.Switch
              label={ctx.t("enabled.title")}
              hideLabel
              checked={settings.value.enabled}
              disabled={!settings.value.enabled && !props.images().length}
              onChange={(value) => { cancelUpload(); props.setEnabled(value) }}
            />
          </ctx.ui.SettingsRow>
          <Show when={ctx.desktop}>
            <ctx.ui.SettingsRow
              id="wallpaper-folders"
              title={ctx.t("folders.title")}
              description={
                <div class="opencode-wallpaper-folder">
                  <span>{ctx.t("folders.description")}</span>
                  <code>{props.folder()}</code>
                </div>
              }
            >
              <ctx.ui.Button busy={!!folderRequest()} disabled={!!folderRequest()} onClick={() => { void chooseFolder() }}>
                {ctx.t("folders.choose")}
              </ctx.ui.Button>
            </ctx.ui.SettingsRow>
          </Show>
          <ctx.ui.SettingsRow id="wallpaper-preset" title={
            <div class="opencode-wallpaper-gallery-heading">
              <span>{ctx.t("preset.title")}</span>
              <div class="opencode-wallpaper-gallery-controls">
                <ctx.ui.Select<WallpaperFilter>
                  label={ctx.t("gallery.filter")}
                  value={filter()}
                  options={(["all", "static", "live"] as const).map((value) => ({ value, label: ctx.t(`gallery.${value}`) }))}
                  onChange={(value) => { setHovered(undefined); setFocused(undefined); setExpanded(false); setFilter(value) }}
                />
                <ctx.ui.Select<"cover" | "contain">
                  label={ctx.t("fit.title")}
                  value={settings.value.fit}
                  options={[
                    { value: "cover", label: ctx.t("fit.cover") },
                    { value: "contain", label: ctx.t("fit.contain") },
                  ]}
                  onChange={(value) => settings.update((draft) => { draft.fit = value })}
                />
              </div>
            </div>
          }>
            <div class="opencode-wallpaper-gallery-section">
              <div ref={gallery} id={galleryId} class="opencode-wallpaper-gallery">
                <For each={visibleImages()}>
                  {(preset) => (
                    <div class="opencode-wallpaper-tile">
                      <button
                        type="button"
                        class="opencode-wallpaper-choice"
                        aria-label={wallpaperTitle(preset, ctx.t)}
                        aria-description={isLiveWallpaper(preset) ? ctx.t("image.live") : undefined}
                        aria-pressed={props.selected()?.id === preset.id}
                        onPointerEnter={(event) => { if (event.pointerType !== "touch" && isLiveWallpaper(preset)) setHovered(preset.id) }}
                        onPointerLeave={() => { if (hovered() === preset.id) setHovered(undefined) }}
                        onFocus={(event) => { if (event.currentTarget.matches(":focus-visible") && isLiveWallpaper(preset)) setFocused(preset.id) }}
                        onBlur={() => { if (focused() === preset.id) setFocused(undefined) }}
                        onClick={() => select(preset.id)}
                      >
                        <WallpaperThumbnail choice={preset} cache={props.thumbnails} t={ctx.t} preview={preview() === preset.id} read={props.read} />
                        <span class="opencode-wallpaper-caption">
                          <span>{wallpaperTitle(preset, ctx.t)}</span>
                          <Show when={isLiveWallpaper(preset)}>
                            <WallpaperLiveIcon label={ctx.t("image.live")} />
                          </Show>
                        </span>
                      </button>
                      <Show when={canRemoveWallpaper(preset)}>
                        <button
                          type="button"
                          class="opencode-wallpaper-remove"
                          aria-label={`${ctx.t("image.remove")}: ${wallpaperTitle(preset, ctx.t)}`}
                          title={`${ctx.t("image.remove")}: ${wallpaperTitle(preset, ctx.t)}`}
                          onClick={() => {
                            cancelUpload()
                            settings.update((draft) => { removeWallpaper(draft, preset, props.images()) })
                          }}
                        >
                          X
                        </button>
                      </Show>
                    </div>
                  )}
                </For>
                <button
                  type="button"
                  class="opencode-wallpaper-add"
                  aria-label={ctx.t(request() ? "image.loading" : "image.choose")}
                  aria-busy={!!request()}
                  disabled={!!request()}
                  onClick={() => fileInput.click()}
                >
                  <span class="opencode-wallpaper-add-icon" aria-hidden="true">+</span>
                </button>
              </div>
              <Show when={!filtered().length}><p class="opencode-wallpaper-gallery-empty">{ctx.t("gallery.empty")}</p></Show>
              <Show when={expanded() || filtered().length > limit()}>
                <div class="opencode-wallpaper-gallery-toggle">
                  <WallpaperGalleryToggle
                    expanded={expanded()}
                    controls={galleryId}
                    label={ctx.t(expanded() ? "gallery.showLess" : "gallery.showMore")}
                    onToggle={() => setExpanded((value) => !value)}
                  />
                </div>
              </Show>
            </div>
            <input
              ref={fileInput}
              class="opencode-wallpaper-file-input"
              type="file"
              hidden
              accept="image/png,image/jpeg,image/webp,image/gif,image/apng"
              aria-label={ctx.t("image.choose")}
              disabled={!!request()}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ""
                if (file) void upload(file)
              }}
            />
          </ctx.ui.SettingsRow>
          <div class="opencode-wallpaper-slideshow" role="group" aria-label={ctx.t("slideshow.title")}>
            <ctx.ui.SettingsRow
              id="wallpaper-slideshow"
              title={ctx.t("slideshow.title")}
              description={
                <span>
                  {ctx.t("slideshow.description")}
                </span>
              }
            >
              <ctx.ui.Switch
                label={ctx.t("slideshow.title")}
                hideLabel
                checked={!!settings.value.slideshow}
                disabled={!settings.value.slideshow && props.images().length < 2}
                onChange={(value) => settings.update((draft) => { draft.slideshow = value })}
              />
            </ctx.ui.SettingsRow>
            <Show when={settings.value.slideshow}>
              <div class="opencode-wallpaper-slideshow-options">
                <ctx.ui.SettingsRow
                  id="wallpaper-transition"
                  title={ctx.t("transition.title")}
                  description={ctx.t("transition.description")}
                >
                  <ctx.ui.Select<WallpaperTransition>
                    label={ctx.t("transition.title")}
                    value={settings.value.transition}
                    options={[
                      { value: "none", label: ctx.t("transition.none") },
                      { value: "fade", label: ctx.t("transition.fade") },
                    ]}
                    onChange={(value) => settings.update((draft) => { draft.transition = value })}
                  />
                </ctx.ui.SettingsRow>
                <ctx.ui.SettingsRow
                  id="wallpaper-duration"
                  title={ctx.t("duration.title")}
                  description={ctx.t("duration.description")}
                >
                  <label class="opencode-wallpaper-duration">
                    <input
                      type="number"
                      min={slideshowControls.min}
                      max={slideshowControls.max}
                      step="1"
                      value={settings.value.duration}
                      aria-label={ctx.t("duration.title")}
                      onChange={(event) => {
                        const input = event.currentTarget
                        const value = input.valueAsNumber
                        if (Number.isInteger(value) && value >= slideshowControls.min && value <= slideshowControls.max) {
                          settings.update((draft) => { draft.duration = value })
                        } else input.value = String(settings.value.duration)
                      }}
                    />
                  </label>
                </ctx.ui.SettingsRow>
              </div>
            </Show>
          </div>
          <For each={appearanceKeys}>
            {(key) => <ctx.ui.SettingsRow
              id={`wallpaper-${key}`}
              title={ctx.t(`${key}.title`)}
              description={ctx.t(`${key}.description`)}
            >
              <label class="opencode-wallpaper-range">
                <input
                  type="range"
                  min={appearanceControls[key].min}
                  max={appearanceControls[key].max}
                  step="1"
                  value={appearance()[key]}
                  aria-label={ctx.t(`${key}.title`)}
                  onInput={(event) => settings.update((draft) => { draft[key] = event.currentTarget.valueAsNumber })}
                />
                <output>{appearance()[key]}%</output>
              </label>
            </ctx.ui.SettingsRow>}
          </For>
        </ctx.ui.SettingsSection>
      </div>
    </ctx.ui.SettingsLayout>
  )
}
