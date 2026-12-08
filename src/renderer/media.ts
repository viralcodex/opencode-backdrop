import { createEffect, createMemo, on, onCleanup, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import type { WallpaperChoice } from "../shared/model"
import type { WallpaperReader } from "./render"
import { wallpaperPanels } from "./style"
import { thumbnail } from "./image"

export function createWallpaperMedia(selected: Accessor<WallpaperChoice | undefined>, read: WallpaperReader) {
  const [state, setState] = createStore({ url: "", loading: false, error: "" })
  const source = createMemo(selected, undefined, {
    equals: (left, right) => left?.id === right?.id && left?.version === right?.version && left?.kind === right?.kind,
  })
  createEffect(on(source, (choice) => {
    const controller = new AbortController()
    let release: (() => void) | undefined
    onCleanup(() => { controller.abort(); release?.() })
    setState({ url: "", loading: !!choice, error: "" })
    if (!choice?.kind) return
    void read(choice, controller.signal).then((url) => {
      controller.signal.throwIfAborted()
      release = mountWallpaperMedia(url, choice.kind!, (error) => {
        if (!controller.signal.aborted) setState({ loading: false, error, url: error ? "" : url })
      }, controller.signal)
      setState({ url })
    }).catch((error) => {
      if (!controller.signal.aborted) setState({ loading: false, error: error instanceof Error ? error.message : String(error) })
    })
  }))
  return state
}

function mountWallpaperMedia(url: string, kind: "video" | "html", loaded: (error: string) => void, signal: AbortSignal) {
  const element = wallpaperMediaElement(url, kind, loaded)
  element.className = "opencode-wallpaper-media"
  let frame = 0
  const attach = () => {
    frame = 0
    const panel = [...document.querySelectorAll<HTMLElement>(wallpaperPanels)].findLast((panel) =>
      panel.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && panel.getBoundingClientRect().height > 0,
    )
    if (element.parentElement === panel) return
    element.parentElement?.removeAttribute("data-wallpaper-media")
    if (panel) {
      panel.setAttribute("data-wallpaper-media", "")
      panel.append(element)
      if (element instanceof HTMLVideoElement) void element.play().catch(() => {})
    } else {
      if (element instanceof HTMLVideoElement) element.pause()
      element.remove()
    }
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(attach) }
  let interrupted = document.hidden
  const interrupt = () => { interrupted = true }
  const resume = () => {
    if (document.hidden) return
    if (interrupted && element.isConnected) {
      if (element instanceof HTMLVideoElement) void element.play().catch(() => {})
      else element.src = url
    }
    interrupted = false
    schedule()
  }
  window.addEventListener("blur", interrupt, { signal })
  window.addEventListener("focus", resume, { signal })
  document.addEventListener("visibilitychange", () => document.hidden ? interrupt() : resume(), { signal })
  const observer = new MutationObserver(schedule)
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "data-active"] })
  const resized = new ResizeObserver(schedule)
  resized.observe(document.body)
  window.addEventListener("resize", schedule, { signal })
  attach()
  return () => {
    observer.disconnect()
    resized.disconnect()
    cancelAnimationFrame(frame)
    element.parentElement?.removeAttribute("data-wallpaper-media")
    element.remove()
    element.removeAttribute("src")
    if (element instanceof HTMLVideoElement) element.load()
  }
}

export function wallpaperMediaElement(url: string, kind: "video" | "html", loaded: (error: string) => void) {
  const element = document.createElement(kind === "video" ? "video" : "iframe")
  element.setAttribute("aria-hidden", "true")
  element.tabIndex = -1
  element.inert = true
  element.onerror = () => loaded("image.decodeError")
  if (element instanceof HTMLVideoElement) {
    element.autoplay = true
    element.muted = true
    element.loop = true
    element.playsInline = true
    element.onloadeddata = () => loaded("")
  } else {
    element.setAttribute("sandbox", "allow-scripts")
    element.referrerPolicy = "no-referrer"
    element.onload = () => loaded("")
  }
  element.src = url
  return element
}

export async function videoThumbnailBlob(url: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const video = document.createElement("video")
  video.muted = true
  video.preload = "auto"
  video.crossOrigin = "anonymous"
  const listeners = new AbortController()
  const timeout = AbortSignal.timeout(15000)
  const lifetime = AbortSignal.any([signal, timeout])
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve()
      video.onerror = () => reject(new Error("image.decodeError", { cause: video.error }))
      lifetime.addEventListener("abort", () => reject(signal.aborted ? signal.reason : new Error("image.decodeError")), { once: true, signal: listeners.signal })
      lifetime.throwIfAborted()
      video.src = url
    })
    return await thumbnail(video, video.videoWidth, video.videoHeight, signal)
  } finally {
    listeners.abort()
    video.onloadeddata = null
    video.onerror = null
    video.removeAttribute("src")
    video.load()
  }
}
