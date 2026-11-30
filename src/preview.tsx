import { createEffect, createSignal, on, onCleanup, Show } from "solid-js"
import { wallpaperBlob } from "./image"
import { wallpaperMediaElement } from "./media"
import type { WallpaperChoice } from "./model"
import type { WallpaperReader } from "./render"

export function WallpaperPreview(props: { choice: WallpaperChoice; read: WallpaperReader }) {
  const [element, setElement] = createSignal<HTMLImageElement | HTMLVideoElement | HTMLIFrameElement>()
  createEffect(on(() => props.choice, (choice) => {
    const controller = new AbortController()
    let preview: ReturnType<typeof element>
    let url = ""
    setElement(undefined)
    onCleanup(() => {
      controller.abort()
      preview?.removeAttribute("src")
      if (preview instanceof HTMLVideoElement) preview.load()
      if (url) URL.revokeObjectURL(url)
    })
    void Promise.resolve(choice.image ?? props.read(choice, controller.signal)).then((source) => {
      controller.signal.throwIfAborted()
      const loaded = (error = "") => { if (!error && preview) preview.style.opacity = "1" }
      if (choice.kind) preview = wallpaperMediaElement(source, choice.kind, loaded)
      else {
        preview = new Image()
        preview.alt = ""
        preview.onload = () => loaded()
        url = URL.createObjectURL(wallpaperBlob(source))
        preview.src = url
      }
      preview.className = "opencode-wallpaper-preview-media"
      preview.style.opacity = "0"
      setElement(preview)
    }).catch(() => {})
  }))
  return <Show when={element()}>{(element) => element()}</Show>
}
