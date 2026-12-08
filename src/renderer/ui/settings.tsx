import { createRenderEffect, createSignal, For, on, onCleanup, Show, type Accessor, type JSX } from "solid-js"
import { usePlugin, type SetupContext } from "@opencode/plugin/gui"
import type { WallpaperPluginDefinition } from "../../shared/definition"
import { WallpaperGallery } from "./gallery"
import { createTranslator, type Translator } from "../../shared/i18n/en"
import { uploadImage } from "../image"
import {
  changeWallpaper,
  checkWallpaperDuplicate,
  createUploadWallpaperId,
  removeWallpaper,
  type WallpaperChoice,
} from "../../shared/model"
import { appearanceControls, appearanceKeys, canAddUpload, maxUploadedImages } from "../../shared/preferences"
import type { WallpaperReader } from "../render"
import { WallpaperSlideshowSettings } from "./slideshow-settings"
import type { ThumbnailCache } from "../thumbnail-cache"
import { formatWallpaperError, WallpaperError } from "../../shared/wallpaper-error"

export interface WallpaperSettingsProps {
  images: Accessor<readonly WallpaperChoice[]>
  selected: Accessor<WallpaperChoice | undefined>
  select: (choice: string) => void
  setEnabled: (enabled: boolean) => void
  thumbnails: ThumbnailCache
  read: WallpaperReader
  folder: Accessor<string>
  changeFolder: (folder: string, signal: AbortSignal) => Promise<boolean>
}

function createUploadManager(options: {
  ctx: SetupContext<WallpaperPluginDefinition>
  t: Translator
  images: Accessor<readonly WallpaperChoice[]>
}) {
  const { ctx, t, images } = options
  const settings = ctx.stores.preferences
  const [request, setRequest] = createSignal<AbortController | undefined>()

  const cancel = () => {
    request()?.abort()
    setRequest(undefined)
  }

  onCleanup(cancel)
  createRenderEffect(
    on(
      () => [settings.value.enabled, settings.value.preset] as const,
      cancel,
      { defer: true },
    ),
  )

  async function upload(file: File): Promise<void> {
    cancel()
    const controller = new AbortController()
    setRequest(controller)
    const signal = AbortSignal.any([controller.signal, ctx.signal])
    try {
      if (settings.value.images.length >= maxUploadedImages) {
        throw new WallpaperError("image.uploadLimitError")
      }
      checkWallpaperDuplicate({ name: file.name }, settings.value, images())
      const source = await uploadImage(file, signal)
      if (signal.aborted) {
        return
      }
      // Recheck capacity and duplicates at commit time in case another window modified preferences.
      if (!canAddUpload(settings.value.images, source)) {
        throw new WallpaperError("image.uploadLimitError")
      }
      checkWallpaperDuplicate({ name: file.name, image: source }, settings.value, images())
      if (request() === controller) {
        setRequest(undefined)
      }
      settings.update((draft) => {
        const id = createUploadWallpaperId(crypto.randomUUID())
        draft.images.push({ id, name: file.name, image: source })
        changeWallpaper(draft, id)
      })
    } catch (error) {
      if (!signal.aborted) {
        ctx.toast.show({ variant: "error", title: t("title"), description: formatWallpaperError(error, t) })
      }
    } finally {
      if (request() === controller) {
        setRequest(undefined)
      }
    }
  }

  return {
    busy: () => Boolean(request()),
    cancel,
    upload,
  }
}

function createFolderPicker(options: {
  ctx: SetupContext<WallpaperPluginDefinition>
  t: Translator
  cancelUpload: () => void
  changeFolder: (folder: string, signal: AbortSignal) => Promise<boolean>
}) {
  const { ctx, t, cancelUpload, changeFolder } = options
  const [request, setRequest] = createSignal<AbortController | undefined>()

  onCleanup(() => {
    request()?.abort()
  })

  async function choose(): Promise<void> {
    if (!ctx.desktop || request()) {
      return
    }
    const controller = new AbortController()
    setRequest(controller)
    const signal = AbortSignal.any([controller.signal, ctx.signal])
    try {
      const [folder] = await ctx.desktop.pick({ directory: true, title: t("folders.choose") })
      if (!folder || signal.aborted) {
        return
      }
      cancelUpload()
      await changeFolder(folder, signal)
    } catch (error) {
      if (!signal.aborted) {
        ctx.toast.show({
          variant: "error",
          title: t("folders.changeError"),
          description: formatWallpaperError(error, t, "folders.changeError"),
        })
      }
    } finally {
      if (request() === controller) {
        setRequest(undefined)
      }
    }
  }

  return {
    busy: () => Boolean(request()),
    choose,
  }
}

function WallpaperAppearanceRows(props: { t: Translator }) {
  const ctx = usePlugin<WallpaperPluginDefinition>()
  const settings = ctx.stores.preferences
  return (
    <For each={appearanceKeys}>
      {(key) => (
        <ctx.ui.SettingsRow
          id={`wallpaper-${key}`}
          title={props.t(`${key}.title`)}
          description={props.t(`${key}.description`)}
        >
          <label class="opencode-wallpaper-range">
            <input
              type="range"
              min={appearanceControls[key].min}
              max={appearanceControls[key].max}
              step="1"
              value={settings.value[key]}
              aria-label={props.t(`${key}.title`)}
              onInput={(event) => {
                const nextValue = event.currentTarget.valueAsNumber
                settings.update((draft) => {
                  draft[key] = nextValue
                })
              }}
            />
            <output>{settings.value[key]}%</output>
          </label>
        </ctx.ui.SettingsRow>
      )}
    </For>
  )
}

export function WallpaperSettings(props: WallpaperSettingsProps): JSX.Element {
  const ctx = usePlugin<WallpaperPluginDefinition>()
  const t = createTranslator(ctx)
  const settings = ctx.stores.preferences
  const uploader = createUploadManager({ ctx, t, images: () => props.images() })
  const folderPicker = createFolderPicker({
    ctx,
    t,
    cancelUpload: uploader.cancel,
    changeFolder: (folder, signal) => props.changeFolder(folder, signal),
  })

  return (
    <ctx.ui.SettingsLayout title={t("title")} description={t("description")}>
      <div class="opencode-wallpaper-settings">
        <ctx.ui.SettingsSection>
          <ctx.ui.SettingsRow id="wallpaper-enabled" title={t("enabled.title")}>
            <ctx.ui.Switch
              label={t("enabled.title")}
              hideLabel
              checked={settings.value.enabled}
              disabled={!settings.value.enabled && props.images().length === 0}
              onChange={(value) => {
                uploader.cancel()
                props.setEnabled(value)
              }}
            />
          </ctx.ui.SettingsRow>
          <Show when={ctx.desktop}>
            <ctx.ui.SettingsRow
              id="wallpaper-folders"
              title={t("folders.title")}
              description={
                <div class="opencode-wallpaper-folder">
                  <span>{t("folders.description")}</span>
                  <code>{props.folder()}</code>
                </div>
              }
            >
              <ctx.ui.Button
                busy={folderPicker.busy()}
                disabled={folderPicker.busy()}
                onClick={() => {
                  void folderPicker.choose()
                }}
              >
                {t("folders.choose")}
              </ctx.ui.Button>
            </ctx.ui.SettingsRow>
          </Show>
          <WallpaperGallery
            images={props.images}
            selected={props.selected}
            thumbnails={props.thumbnails}
            read={props.read}
            uploading={uploader.busy}
            onSelect={(choice) => {
              uploader.cancel()
              props.select(choice)
            }}
            onRemove={(choice) => {
              uploader.cancel()
              const currentImages = props.images()
              settings.update((draft) => {
                removeWallpaper(draft, choice, currentImages)
              })
            }}
            onUpload={(file) => {
              void uploader.upload(file)
            }}
          />
          <WallpaperSlideshowSettings imageCount={() => props.images().length} />
          <WallpaperAppearanceRows t={t} />
        </ctx.ui.SettingsSection>
      </div>
    </ctx.ui.SettingsLayout>
  )
}
