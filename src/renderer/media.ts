import { createEffect, createMemo, on, onCleanup, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import { htmlSandboxCsp } from "../shared/contract"
import { findVisibleWallpaperPanel, hostLayoutAttributeFilter, isRelevantHostMutation } from "./host-dom"
import { thumbnail, type ThumbnailBlob } from "./image"
import type { MediaKind } from "../shared/media-types"
import { cloneWallpaperChoice, sameMediaIdentity, type WallpaperChoice } from "../shared/model"
import type { WallpaperReader } from "./render"
import { abortReason, errorMessage, isAbortError, WallpaperError } from "../shared/wallpaper-error"

export const DEFAULT_MEDIA_LOAD_TIMEOUT_MS = 15_000

export type WallpaperMediaState = {
  url: string
  loading: boolean
  error: string
}

function playVideoSafely(video: HTMLVideoElement): void {
  void video.play().catch((error: unknown) => {
    // Muted autoplay can still be interrupted by rapid unmount or focus transitions.
    if (isAbortError(error) || (error instanceof DOMException && error.name === "NotAllowedError")) {
      return
    }
    video.dispatchEvent(new Event("error"))
  })
}

export interface WallpaperMediaOptions {
  loadTimeoutMs?: number
}

function attachMediaToPanel(element: HTMLVideoElement | HTMLIFrameElement): void {
  const panel = findVisibleWallpaperPanel()
  if (element.parentElement === panel) {
    return
  }
  element.parentElement?.removeAttribute("data-wallpaper-media")
  if (panel) {
    panel.setAttribute("data-wallpaper-media", "")
    panel.append(element)
    if (element instanceof HTMLVideoElement) {
      playVideoSafely(element)
    }
    return
  }
  if (element instanceof HTMLVideoElement) {
    element.pause()
  }
  element.remove()
}

// Chromium/Electron can freeze sandboxed WebGL/canvas iframes across window blur or visibility
// transitions on macOS; reloading once after an actual interruption restores live animation.
function bindMediaRecoveryListeners(options: {
  element: HTMLVideoElement | HTMLIFrameElement
  url: string
  signal: AbortSignal
  isInactive: () => boolean
  schedule: () => void
}): void {
  const { element, url, signal, isInactive, schedule } = options
  let interrupted = document.hidden

  const interrupt = () => {
    interrupted = true
  }

  const resume = () => {
    if (isInactive() || document.hidden) {
      return
    }
    if (interrupted && element.isConnected) {
      if (element instanceof HTMLVideoElement) {
        playVideoSafely(element)
      } else {
        element.src = url
      }
    }
    interrupted = false
    schedule()
  }

  window.addEventListener("blur", interrupt, { signal })
  window.addEventListener("focus", resume, { signal })
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) {
        interrupt()
      } else {
        resume()
      }
    },
    { signal },
  )
}

function disposeMediaElement(element: HTMLVideoElement | HTMLIFrameElement | undefined): void {
  if (!element) {
    return
  }
  element.onloadeddata = null
  element.onload = null
  element.onerror = null
  element.parentElement?.removeAttribute("data-wallpaper-media")
  element.remove()
  element.removeAttribute("src")
  if (element instanceof HTMLVideoElement) {
    element.load()
  }
}

function mountWallpaperMedia(
  url: string,
  kind: MediaKind,
  callbacks: { onLoaded: () => void; onError: (error: string) => void },
  signal: AbortSignal,
): () => void {
  const mountController = new AbortController()
  const listenerSignal = AbortSignal.any([signal, mountController.signal])
  let frame = 0
  let released = false
  let element: HTMLVideoElement | HTMLIFrameElement | undefined
  let observer: MutationObserver | undefined
  let resized: ResizeObserver | undefined
  const isInactive = () => released || listenerSignal.aborted

  const release = () => {
    if (released) {
      return
    }
    released = true
    mountController.abort()
    observer?.disconnect()
    resized?.disconnect()
    cancelAnimationFrame(frame)
    frame = 0
    disposeMediaElement(element)
  }

  const attach = () => {
    frame = 0
    if (!isInactive() && element) {
      attachMediaToPanel(element)
    }
  }
  const schedule = () => {
    if (!isInactive() && frame === 0) {
      frame = requestAnimationFrame(attach)
    }
  }

  try {
    element = wallpaperMediaElement(url, kind, (error) => {
      if (isInactive()) {
        return
      }
      if (error) {
        callbacks.onError(error)
      } else {
        callbacks.onLoaded()
      }
    })
    element.className = "opencode-wallpaper-media"
    bindMediaRecoveryListeners({ element, url, signal: listenerSignal, isInactive, schedule })
    observer = new MutationObserver((records) => {
      if (!isInactive() && isRelevantHostMutation(records)) {
        schedule()
      }
    })
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: hostLayoutAttributeFilter,
    })
    resized = new ResizeObserver(schedule)
    resized.observe(document.body)
    window.addEventListener("resize", schedule, { signal: listenerSignal })
    attach()
  } catch (error) {
    release()
    throw error
  }

  return release
}

function startMediaSession(options: {
  choice: WallpaperChoice
  mediaKind: MediaKind
  read: WallpaperReader
  loadTimeoutMs: number
  setState: (next: Partial<WallpaperMediaState>) => void
}): () => void {
  const { choice, mediaKind, read, loadTimeoutMs, setState } = options
  const controller = new AbortController()
  let release: (() => void) | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let terminated = false
  const isInactive = () => terminated || controller.signal.aborted

  const clearTimer = () => {
    if (timeout !== undefined) {
      clearTimeout(timeout)
      timeout = undefined
    }
  }
  const teardown = () => {
    clearTimer()
    release?.()
    release = undefined
  }
  const terminateWithFailure = (message: string) => {
    if (isInactive()) {
      return
    }
    terminated = true
    controller.abort()
    teardown()
    setState({ url: "", loading: false, error: message })
  }

  if (loadTimeoutMs > 0) {
    timeout = setTimeout(() => {
      terminateWithFailure("image.timeoutError")
    }, loadTimeoutMs)
  }

  void read(choice, controller.signal)
    .then((url) => {
      if (isInactive()) {
        return
      }
      let loaded = false
      const isLoaded = () => loaded
      release = mountWallpaperMedia(
        url,
        mediaKind,
        {
          onLoaded() {
            if (isInactive()) {
              return
            }
            loaded = true
            clearTimer()
            setState({ url, loading: false, error: "" })
          },
          onError: terminateWithFailure,
        },
        controller.signal,
      )
      if (isInactive()) {
        teardown()
      } else if (!isLoaded()) {
        setState({ url })
      }
    })
    .catch((error: unknown) => {
      if (!isInactive()) {
        terminateWithFailure(errorMessage(error))
      }
    })

  return () => {
    terminated = true
    controller.abort()
    teardown()
  }
}

export function createWallpaperMedia(
  selected: Accessor<WallpaperChoice | undefined>,
  read: WallpaperReader,
  options: WallpaperMediaOptions = {},
): WallpaperMediaState {
  const loadTimeoutMs = options.loadTimeoutMs ?? DEFAULT_MEDIA_LOAD_TIMEOUT_MS
  const [state, setState] = createStore<WallpaperMediaState>({ url: "", loading: false, error: "" })

  // Snapshot reactive fields inside the memo so in-place Solid store mutations trigger reloads.
  const source = createMemo<WallpaperChoice | undefined>(
    () => {
      const choice = selected()
      return choice?.kind ? cloneWallpaperChoice(choice) : undefined
    },
    undefined,
    { equals: sameMediaIdentity },
  )

  createEffect(
    on(source, (choice) => {
      setState({ url: "", loading: choice !== undefined, error: "" })
      if (!choice?.kind) {
        return
      }
      const stop = startMediaSession({ choice, mediaKind: choice.kind, read, loadTimeoutMs, setState })
      onCleanup(stop)
    }),
  )

  return state
}

export function wallpaperMediaElement(
  url: string,
  kind: MediaKind,
  loaded: (error: string) => void,
): HTMLVideoElement | HTMLIFrameElement {
  const element = document.createElement(kind === "video" ? "video" : "iframe")
  element.setAttribute("aria-hidden", "true")
  element.tabIndex = -1
  element.inert = true
  element.onerror = () => {
    loaded("image.decodeError")
  }
  if (element instanceof HTMLVideoElement) {
    element.autoplay = true
    element.muted = true
    element.loop = true
    element.playsInline = true
    element.onloadeddata = () => {
      loaded("")
    }
  } else {
    element.setAttribute("sandbox", "allow-scripts")
    element.setAttribute("csp", htmlSandboxCsp)
    element.referrerPolicy = "no-referrer"
    element.onload = () => {
      loaded("")
    }
  }
  element.src = url
  return element
}

export async function videoThumbnailBlob(url: string, signal: AbortSignal): Promise<ThumbnailBlob> {
  signal.throwIfAborted()
  const video = document.createElement("video")
  video.muted = true
  video.preload = "auto"
  video.crossOrigin = "anonymous"
  const listeners = new AbortController()
  const timeout = AbortSignal.timeout(DEFAULT_MEDIA_LOAD_TIMEOUT_MS)
  const lifetime = AbortSignal.any([signal, timeout])
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => {
        resolve()
      }
      video.onerror = () => {
        reject(new WallpaperError("image.decodeError", { cause: video.error }))
      }
      lifetime.addEventListener(
        "abort",
        () => {
          reject(signal.aborted ? abortReason(signal) : new WallpaperError("image.decodeError"))
        },
        { once: true, signal: listeners.signal },
      )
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
