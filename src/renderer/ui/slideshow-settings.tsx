import { Show, type Accessor, type JSX } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type { WallpaperPluginDefinition } from "../../shared/definition"
import { createTranslator } from "../../shared/i18n/en"
import { isValidDuration, slideshowControls, type WallpaperTransition } from "../../shared/preferences"

const transitionOptions: readonly WallpaperTransition[] = ["none", "fade"]

export interface WallpaperSlideshowSettingsProps {
  imageCount: Accessor<number>
}

export function WallpaperSlideshowSettings(props: WallpaperSlideshowSettingsProps): JSX.Element {
  const ctx = usePlugin<WallpaperPluginDefinition>()
  const t = createTranslator(ctx)
  const settings = ctx.stores.preferences

  return (
    <div class="opencode-wallpaper-slideshow" role="group" aria-label={t("slideshow.title")}>
      <ctx.ui.SettingsRow
        id="wallpaper-slideshow"
        title={t("slideshow.title")}
        description={t("slideshow.description")}
      >
        <ctx.ui.Switch
          label={t("slideshow.title")}
          hideLabel
          checked={settings.value.slideshow}
          disabled={!settings.value.slideshow && props.imageCount() < 2}
          onChange={(value) => {
            settings.update((draft) => {
              draft.slideshow = value
            })
          }}
        />
      </ctx.ui.SettingsRow>
      <Show when={settings.value.slideshow}>
        <div class="opencode-wallpaper-slideshow-options">
          <ctx.ui.SettingsRow
            id="wallpaper-transition"
            title={t("transition.title")}
            description={t("transition.description")}
          >
            <ctx.ui.Select<WallpaperTransition>
              label={t("transition.title")}
              value={settings.value.transition}
              options={transitionOptions.map((value) => ({ value, label: t(`transition.${value}`) }))}
              onChange={(value) => {
                settings.update((draft) => {
                  draft.transition = value
                })
              }}
            />
          </ctx.ui.SettingsRow>
          <ctx.ui.SettingsRow
            id="wallpaper-duration"
            title={t("duration.title")}
            description={t("duration.description")}
          >
            <label class="opencode-wallpaper-duration">
              <input
                type="number"
                min={slideshowControls.min}
                max={slideshowControls.max}
                step="1"
                value={settings.value.duration}
                aria-label={t("duration.title")}
                onChange={(event) => {
                  const input = event.currentTarget
                  const value = input.valueAsNumber
                  if (isValidDuration(value)) {
                    settings.update((draft) => {
                      draft.duration = value
                    })
                  } else {
                    input.value = String(settings.value.duration)
                  }
                }}
              />
            </label>
          </ctx.ui.SettingsRow>
        </div>
      </Show>
    </div>
  )
}
