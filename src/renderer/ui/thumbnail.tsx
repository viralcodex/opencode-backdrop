import { createSignal, onCleanup, onMount, Show, untrack, type JSX } from "solid-js"
import type { Translator } from "../../shared/i18n/en"
import type { WallpaperChoice } from "../../shared/model"
import { WallpaperPreview } from "./preview"
import { createWallpaperThumbnail, type WallpaperReader } from "../render"
import type { ThumbnailCache } from "../thumbnail-cache"
import { formatWallpaperError } from "../../shared/wallpaper-error"

export interface WallpaperThumbnailProps {
  choice: WallpaperChoice
  cache: ThumbnailCache
  t: Translator
  preview?: boolean
  read?: WallpaperReader
}

export function WallpaperThumbnail(props: WallpaperThumbnailProps): JSX.Element {
  const initiallyCached = untrack(() => Boolean(props.cache.peek(props.choice)))
  const [visible, setVisible] = createSignal(initiallyCached)
  let element: HTMLSpanElement | undefined

  onMount(() => {
    if (!element) {
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        setVisible(entries.some((entry) => entry.isIntersecting))
      },
      { rootMargin: "200px" },
    )
    observer.observe(element)
    onCleanup(() => {
      observer.disconnect()
    })
  })

  const cache = untrack(() => props.cache)
  const image = createWallpaperThumbnail(() => {
    if (!visible()) {
      return undefined
    }
    if (props.choice.kind === "html" && !props.choice.poster) {
      return undefined
    }
    return props.choice
  }, cache)

  return (
    <span
      ref={(node) => {
        element = node
      }}
      class="opencode-wallpaper-thumbnail"
      aria-busy={image.loading}
    >
      <Show
        when={image.url}
        fallback={
          <Show
            when={props.choice.kind === "html"}
            fallback={
              <Show when={image.error}>
                <span
                  title={formatWallpaperError(image.error, props.t)}
                  aria-label={formatWallpaperError(image.error, props.t)}
                >
                  {props.t("image.unavailable")}
                </span>
              </Show>
            }
          >
            <span>{props.t("image.live")}</span>
          </Show>
        }
      >
        {(url) => <img src={url()} alt="" />}
      </Show>
      <Show when={props.preview && props.read}>
        {(read) => <WallpaperPreview choice={props.choice} read={read()} />}
      </Show>
    </span>
  )
}
