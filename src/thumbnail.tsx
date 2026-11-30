import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { imageError } from "./image"
import type { WallpaperChoice } from "./model"
import { createWallpaperThumbnail } from "./render"
import type { ThumbnailCache } from "./thumbnail-cache"
import type { WallpaperReader } from "./render"
import { WallpaperPreview } from "./preview"

export function WallpaperThumbnail(props: { choice: WallpaperChoice; cache: ThumbnailCache; t: (key: string) => string; preview?: boolean; read?: WallpaperReader }) {
  const [visible, setVisible] = createSignal(!!props.cache.peek(props.choice))
  let element!: HTMLSpanElement
  onMount(() => {
    const observer = new IntersectionObserver((entries) => {
      setVisible(entries.some((entry) => entry.isIntersecting))
    }, { rootMargin: "200px" })
    observer.observe(element)
    onCleanup(() => observer.disconnect())
  })
  const image = createWallpaperThumbnail(() => visible() && (props.choice.kind !== "html" || props.choice.poster) ? props.choice : undefined, props.cache)
  return <span ref={element} class="opencode-wallpaper-thumbnail" aria-busy={image.loading}>
    <Show when={image.url} fallback={
      <Show when={props.choice.kind === "html"} fallback={<Show when={image.error}>
        <span title={imageError(image.error, props.t)} aria-label={imageError(image.error, props.t)}>
          {props.t("image.unavailable")}
        </span>
      </Show>}><span>{props.t("image.live")}</span></Show>
    }>
      {(url) => <img src={url()} alt="" />}
    </Show>
    <Show when={props.preview && props.read}>{(read) => <WallpaperPreview choice={props.choice} read={read()} />}</Show>
  </span>
}
