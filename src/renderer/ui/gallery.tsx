import { createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show, type Accessor, type JSX } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type { WallpaperPluginDefinition } from "../../shared/definition"
import { createTranslator, type Translator } from "../../shared/i18n/en"
import { WallpaperLiveIcon } from "./live-icon"
import {
  canRemoveWallpaper,
  filterWallpapers,
  isLiveWallpaper,
  wallpaperTitle,
  type WallpaperChoice,
  type WallpaperFilter,
} from "../../shared/model"
import type { WallpaperFit } from "../../shared/preferences"
import type { WallpaperReader } from "../render"
import { WallpaperThumbnail } from "./thumbnail"
import type { ThumbnailCache } from "../thumbnail-cache"

const filterOptions: readonly WallpaperFilter[] = ["all", "static", "live"]
const fitOptions: readonly WallpaperFit[] = ["cover", "contain"]

interface WallpaperTileProps {
  preset: WallpaperChoice
  selected: boolean
  preview: boolean
  thumbnails: ThumbnailCache
  read: WallpaperReader
  t: Translator
  onHover(id: string | undefined): void
  onFocus(id: string | undefined): void
  onSelect(id: string): void
  onRemove(choice: WallpaperChoice): void
}

function WallpaperGalleryTile(props: WallpaperTileProps) {
  return (
    <div class="opencode-wallpaper-tile">
      <button
        type="button"
        class="opencode-wallpaper-choice"
        aria-label={wallpaperTitle(props.preset, props.t)}
        aria-description={isLiveWallpaper(props.preset) ? props.t("image.live") : undefined}
        aria-pressed={props.selected}
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch" && isLiveWallpaper(props.preset)) {
            props.onHover(props.preset.id)
          }
        }}
        onPointerLeave={() => {
          props.onHover(undefined)
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible") && isLiveWallpaper(props.preset)) {
            props.onFocus(props.preset.id)
          }
        }}
        onBlur={() => {
          props.onFocus(undefined)
        }}
        onClick={() => {
          props.onSelect(props.preset.id)
        }}
      >
        <WallpaperThumbnail
          choice={props.preset}
          cache={props.thumbnails}
          t={props.t}
          preview={props.preview}
          read={props.read}
        />
        <span class="opencode-wallpaper-caption">
          <span>{wallpaperTitle(props.preset, props.t)}</span>
          <Show when={isLiveWallpaper(props.preset)}>
            <WallpaperLiveIcon label={props.t("image.live")} />
          </Show>
        </span>
      </button>
      <Show when={canRemoveWallpaper(props.preset)}>
        <button
          type="button"
          class="opencode-wallpaper-remove"
          aria-label={`${props.t("image.remove")}: ${wallpaperTitle(props.preset, props.t)}`}
          title={`${props.t("image.remove")}: ${wallpaperTitle(props.preset, props.t)}`}
          onClick={() => {
            props.onRemove(props.preset)
          }}
        >
          <span aria-hidden="true">×</span>
        </button>
      </Show>
    </div>
  )
}

export interface WallpaperGalleryProps {
  images: Accessor<readonly WallpaperChoice[]>
  selected: Accessor<WallpaperChoice | undefined>
  thumbnails: ThumbnailCache
  read: WallpaperReader
  uploading: Accessor<boolean>
  onSelect(choice: string): void
  onRemove(choice: WallpaperChoice): void
  onUpload(file: File): void
}

function WallpaperGalleryHeading(props: {
  filter: WallpaperFilter
  fit: WallpaperFit
  t: Translator
  onFilterChange(nextFilter: WallpaperFilter): void
  onFitChange(nextFit: WallpaperFit): void
}) {
  const ctx = usePlugin<WallpaperPluginDefinition>()
  return (
    <div class="opencode-wallpaper-gallery-heading">
      <span>{props.t("preset.title")}</span>
      <div class="opencode-wallpaper-gallery-controls">
        <ctx.ui.Select<WallpaperFilter>
          label={props.t("gallery.filter")}
          value={props.filter}
          options={filterOptions.map((value) => ({ value, label: props.t(`gallery.${value}`) }))}
          onChange={(nextFilter) => {
            props.onFilterChange(nextFilter)
          }}
        />
        <ctx.ui.Select<WallpaperFit>
          label={props.t("fit.title")}
          value={props.fit}
          options={fitOptions.map((value) => ({ value, label: props.t(`fit.${value}`) }))}
          onChange={(nextFit) => {
            props.onFitChange(nextFit)
          }}
        />
      </div>
    </div>
  )
}

function WallpaperGalleryFooter(props: {
  galleryId: string
  empty: boolean
  canToggle: boolean
  expanded: boolean
  uploading: boolean
  t: Translator
  onToggle(): void
  onFileInputRef(element: HTMLInputElement): void
  onUpload(file: File): void
}) {
  return (
    <>
      <Show when={props.empty}>
        <p class="opencode-wallpaper-gallery-empty">{props.t("gallery.empty")}</p>
      </Show>
      <Show when={props.canToggle}>
        <div class="opencode-wallpaper-gallery-toggle">
          <button
            type="button"
            class="opencode-wallpaper-gallery-toggle-button"
            aria-expanded={props.expanded}
            aria-controls={props.galleryId}
            onClick={() => {
              props.onToggle()
            }}
          >
            {props.t(props.expanded ? "gallery.showLess" : "gallery.showMore")}
          </button>
        </div>
      </Show>
      <input
        ref={(element) => {
          props.onFileInputRef(element)
        }}
        class="opencode-wallpaper-file-input"
        type="file"
        hidden
        accept="image/png,image/jpeg,image/webp,image/gif,image/apng"
        aria-label={props.t("image.choose")}
        disabled={props.uploading}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ""
          if (file) {
            props.onUpload(file)
          }
        }}
      />
    </>
  )
}

function createColumnCount(element: Accessor<HTMLDivElement | undefined>): Accessor<number> {
  const [columns, setColumns] = createSignal(1)
  onMount(() => {
    const target = element()
    if (!target) {
      return
    }
    const measure = () => {
      const tracks = getComputedStyle(target).gridTemplateColumns
      setColumns(tracks === "none" ? 1 : tracks.trim().split(/\s+/).length)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(target)
    measure()
    onCleanup(() => {
      observer.disconnect()
    })
  })
  return columns
}

function WallpaperGalleryGrid(props: {
  galleryId: string
  visibleImages: readonly WallpaperChoice[]
  selectedId: string | undefined
  previewId: string | undefined
  uploading: boolean
  thumbnails: ThumbnailCache
  read: WallpaperReader
  t: Translator
  onGalleryRef(element: HTMLDivElement): void
  onHover(presetId: string, next: string | undefined): void
  onFocus(presetId: string, next: string | undefined): void
  onSelect(id: string): void
  onRemove(choice: WallpaperChoice): void
  onAddClick(): void
}) {
  return (
    <div
      ref={(element) => {
        props.onGalleryRef(element)
      }}
      id={props.galleryId}
      class="opencode-wallpaper-gallery"
    >
      <For each={props.visibleImages}>
        {(preset) => (
          <WallpaperGalleryTile
            preset={preset}
            selected={props.selectedId === preset.id}
            preview={props.previewId === preset.id}
            thumbnails={props.thumbnails}
            read={props.read}
            t={props.t}
            onHover={(id) => {
              props.onHover(preset.id, id)
            }}
            onFocus={(id) => {
              props.onFocus(preset.id, id)
            }}
            onSelect={(id) => {
              props.onSelect(id)
            }}
            onRemove={(choice) => {
              props.onRemove(choice)
            }}
          />
        )}
      </For>
      <button
        type="button"
        class="opencode-wallpaper-add"
        aria-label={props.t(props.uploading ? "image.loading" : "image.choose")}
        aria-busy={props.uploading}
        disabled={props.uploading}
        onClick={() => {
          props.onAddClick()
        }}
      >
        <span class="opencode-wallpaper-add-icon" aria-hidden="true">+</span>
      </button>
    </div>
  )
}

function createPreviewState() {
  const [hovered, setHovered] = createSignal<string | undefined>()
  const [focused, setFocused] = createSignal<string | undefined>()
  return {
    previewId: () => hovered() ?? focused(),
    clear: () => {
      setHovered(undefined)
      setFocused(undefined)
    },
    onHover: (presetId: string, next: string | undefined) => {
      if (next !== undefined || hovered() === presetId) {
        setHovered(next)
      }
    },
    onFocus: (presetId: string, next: string | undefined) => {
      if (next !== undefined || focused() === presetId) {
        setFocused(next)
      }
    },
  }
}

export function WallpaperGallery(props: WallpaperGalleryProps): JSX.Element {
  const ctx = usePlugin<WallpaperPluginDefinition>()
  const t = createTranslator(ctx)
  const settings = ctx.stores.preferences
  const [expanded, setExpanded] = createSignal(false)
  const [filter, setFilter] = createSignal<WallpaperFilter>("all")
  const preview = createPreviewState()
  const galleryId = createUniqueId()
  let gallery: HTMLDivElement | undefined
  let fileInput: HTMLInputElement | undefined
  const columns = createColumnCount(() => gallery)
  const collapsedLimit = () => columns() * 2 - 1
  const filtered = createMemo(() => filterWallpapers(props.images(), filter()))
  const visibleImages = createMemo(() => (expanded() ? filtered() : filtered().slice(0, collapsedLimit())))

  const onFilterChange = (nextFilter: WallpaperFilter) => {
    preview.clear()
    setExpanded(false)
    setFilter(nextFilter)
  }
  const onFitChange = (nextFit: WallpaperFit) => {
    settings.update((draft) => {
      draft.fit = nextFit
    })
  }

  return (
    <ctx.ui.SettingsRow
      id="wallpaper-preset"
      title={
        <WallpaperGalleryHeading
          filter={filter()}
          fit={settings.value.fit}
          t={t}
          onFilterChange={onFilterChange}
          onFitChange={onFitChange}
        />
      }
    >
      <div class="opencode-wallpaper-gallery-section">
        <WallpaperGalleryGrid
          galleryId={galleryId}
          visibleImages={visibleImages()}
          selectedId={props.selected()?.id}
          previewId={preview.previewId()}
          uploading={props.uploading()}
          thumbnails={props.thumbnails}
          read={props.read}
          t={t}
          onGalleryRef={(element) => {
            gallery = element
          }}
          onHover={preview.onHover}
          onFocus={preview.onFocus}
          onSelect={(id) => { props.onSelect(id) }}
          onRemove={(choice) => { props.onRemove(choice) }}
          onAddClick={() => { fileInput?.click() }}
        />
        <WallpaperGalleryFooter
          galleryId={galleryId}
          empty={filtered().length === 0}
          canToggle={expanded() || filtered().length > collapsedLimit()}
          expanded={expanded()}
          uploading={props.uploading()}
          t={t}
          onToggle={() => { setExpanded((value) => !value) }}
          onFileInputRef={(element) => { fileInput = element }}
          onUpload={(file) => { props.onUpload(file) }}
        />
      </div>
    </ctx.ui.SettingsRow>
  )
}
