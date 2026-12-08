import { createEffect, createMemo, createSignal, on, onCleanup, type JSX } from "solid-js"
import { decodeWallpaper, wallpaperBlob } from "../image"
import { wallpaperMediaElement } from "../media"
import { cloneWallpaperChoice, sameWallpaper, type WallpaperChoice } from "../../shared/model"
import type { WallpaperReader } from "../render"
import { isAbortError } from "../../shared/wallpaper-error"

export interface WallpaperPreviewProps {
  choice: WallpaperChoice
  read: WallpaperReader
}

function disposePreviewElement(
  preview: HTMLImageElement | HTMLVideoElement | HTMLIFrameElement | undefined,
  objectUrl: string,
): void {
  if (preview) {
    preview.onload = null
    preview.onerror = null
    preview.removeAttribute("src")
    if (preview instanceof HTMLVideoElement) {
      preview.onloadeddata = null
      preview.load()
    }
  }
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl)
  }
}

export function WallpaperPreview(props: WallpaperPreviewProps): JSX.Element {
  const [element, setElement] = createSignal<HTMLImageElement | HTMLVideoElement | HTMLIFrameElement | undefined>()

  const snapshot = createMemo(
    () => cloneWallpaperChoice(props.choice),
    undefined,
    { equals: sameWallpaper },
  )

  createEffect(
    on(snapshot, (choice) => {
      const controller = new AbortController()
      let preview: HTMLImageElement | HTMLVideoElement | HTMLIFrameElement | undefined
      let url = ""
      setElement(undefined)

      const cleanupPreview = () => {
        disposePreviewElement(preview, url)
        preview = undefined
        url = ""
      }

      onCleanup(() => {
        controller.abort()
        cleanupPreview()
      })

      const sourcePromise =
        choice.image !== undefined ? Promise.resolve(choice.image) : props.read(choice, controller.signal)

      void sourcePromise
        .then(async (source) => {
          controller.signal.throwIfAborted()
          if (choice.kind) {
            preview = wallpaperMediaElement(source, choice.kind, (error) => {
              if (controller.signal.aborted) {
                return
              }
              if (error) {
                cleanupPreview()
                setElement(undefined)
                return
              }
              if (preview) {
                preview.style.opacity = "1"
              }
            })
            preview.className = "opencode-wallpaper-preview-media"
            preview.style.opacity = "0"
            setElement(preview)
            return
          }
          url = URL.createObjectURL(wallpaperBlob(source))
          const decoded = await decodeWallpaper(url, controller.signal)
          if (controller.signal.aborted) {
            cleanupPreview()
            return
          }
          decoded.alt = ""
          decoded.className = "opencode-wallpaper-preview-media"
          preview = decoded
          setElement(decoded)
        })
        .catch((error: unknown) => {
          cleanupPreview()
          if (!controller.signal.aborted && !isAbortError(error)) {
            setElement(undefined)
          }
        })
    }),
  )

  return <>{element()}</>
}
