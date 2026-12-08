import {
  batch,
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js"
import { createStore } from "solid-js/store"
import { decodeWallpaper, wallpaperBlob } from "./image"
import { cloneWallpaperChoice, sameWallpaper, type WallpaperChoice } from "../shared/model"
import { wallpaperFadeDuration } from "../shared/preferences"
import type { ThumbnailCache, ThumbnailLease } from "./thumbnail-cache"
import { errorMessage } from "../shared/wallpaper-error"

export type WallpaperReader = (image: WallpaperChoice, signal: AbortSignal) => Promise<string>

function imageSource(selected: Accessor<WallpaperChoice | undefined>): Accessor<WallpaperChoice | undefined> {
  return createMemo(
    () => {
      const choice = selected()
      return choice ? cloneWallpaperChoice(choice) : undefined
    },
    undefined,
    { equals: sameWallpaper },
  )
}

export type WallpaperFrame = {
  url: string
  width: number
  height: number
}

export type WallpaperFade = {
  show: boolean
  duration: number
}

export interface WallpaperVisibility {
  enabled: Accessor<boolean>
  fade: Accessor<WallpaperFade | undefined>
}

export function createWallpaperVisibility(
  enabled: Accessor<boolean>,
  loaded: Accessor<boolean>,
  reducedMotion: Accessor<boolean>,
): WallpaperVisibility {
  const [paint, setPaint] = createSignal(enabled())
  const [fade, setFade] = createSignal<WallpaperFade | undefined>()
  let timer: ReturnType<typeof setTimeout> | undefined

  const cancel = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const start = (show: boolean) => {
    cancel()
    const duration = loaded() && !reducedMotion() ? wallpaperFadeDuration : 0
    batch(() => {
      setFade(duration > 0 ? { show, duration } : undefined)
      if (duration === 0 && !show) {
        setPaint(false)
      }
    })
    if (duration > 0) {
      timer = setTimeout(() => {
        timer = undefined
        batch(() => {
          setFade(undefined)
          if (!show) {
            setPaint(false)
          }
        })
      }, duration)
    }
  }

  createEffect(
    on(
      () => [enabled(), reducedMotion()] as const,
      ([show, reduced]) => {
        cancel()
        if (!show) {
          start(false)
          return
        }
        setPaint(true)
        if (reduced) {
          setFade(undefined)
        }
      },
    ),
  )

  createEffect(
    on(
      () => enabled() && loaded(),
      (show, previous) => {
        if (show && !previous) {
          start(true)
        }
      },
    ),
  )

  onCleanup(cancel)
  return { enabled: paint, fade }
}

export type WallpaperImageState = {
  url: string
  width: number
  height: number
  loading: boolean
  error: string
  choice: WallpaperChoice | undefined
  previous: WallpaperFrame | undefined
  transition: number
}

export interface WallpaperImageOptions {
  transition?: Accessor<number>
  holdWhile?: Accessor<boolean>
}

async function decodeWallpaperChoice(
  choice: WallpaperChoice,
  read: WallpaperReader,
  signal: AbortSignal,
): Promise<WallpaperFrame> {
  const data = choice.image ?? (await read(choice, signal))
  signal.throwIfAborted()
  const objectUrl = URL.createObjectURL(wallpaperBlob(data))
  try {
    const decoded = await decodeWallpaper(objectUrl, signal)
    signal.throwIfAborted()
    return { url: objectUrl, width: decoded.naturalWidth, height: decoded.naturalHeight }
  } catch (error) {
    URL.revokeObjectURL(objectUrl)
    throw error
  }
}

function createFrameLifecycle(
  state: WallpaperImageState,
  setState: (next: Partial<WallpaperImageState>) => void,
) {
  let expiry: ReturnType<typeof setTimeout> | undefined

  function releasePrevious(): void {
    if (expiry !== undefined) {
      clearTimeout(expiry)
      expiry = undefined
    }
    if (state.previous) {
      URL.revokeObjectURL(state.previous.url)
    }
    setState({ previous: undefined, transition: 0 })
  }

  function clearCurrent(): void {
    releasePrevious()
    if (state.url) {
      URL.revokeObjectURL(state.url)
    }
    setState({ url: "", width: 0, height: 0, choice: undefined, loading: false, error: "" })
  }

  function commit(frame: WallpaperFrame, choice: WallpaperChoice, duration: number): void {
    releasePrevious()
    const previous =
      state.url && duration > 0 ? { url: state.url, width: state.width, height: state.height } : undefined
    if (state.url && !previous) {
      URL.revokeObjectURL(state.url)
    }
    setState({
      ...frame,
      choice,
      previous,
      transition: previous ? duration : 0,
      loading: false,
      error: "",
    })
    if (previous) {
      expiry = setTimeout(releasePrevious, duration)
    }
  }

  function dispose(): void {
    releasePrevious()
    if (state.url) {
      URL.revokeObjectURL(state.url)
    }
  }

  return { clearCurrent, commit, dispose }
}

export function createWallpaperImage(
  selected: Accessor<WallpaperChoice | undefined>,
  read: WallpaperReader,
  options: WallpaperImageOptions = {},
): WallpaperImageState {
  const transition = options.transition ?? (() => 0)
  const holdWhile = options.holdWhile ?? (() => false)
  const [state, setState] = createStore<WallpaperImageState>({
    url: "",
    width: 0,
    height: 0,
    loading: false,
    error: "",
    choice: undefined,
    previous: undefined,
    transition: 0,
  })
  const frames = createFrameLifecycle(state, setState)
  let disposed = false

  onCleanup(() => {
    disposed = true
    frames.dispose()
  })

  const source = imageSource(selected)

  createEffect(
    on(
      () => [source(), holdWhile()] as const,
      ([choice, holding]) => {
        const controller = new AbortController()
        onCleanup(() => {
          controller.abort()
        })
        if (!choice) {
          if (holding && state.url) {
            setState({ loading: false, error: "" })
          } else {
            frames.clearCurrent()
          }
          return
        }
        if (state.url && sameWallpaper(choice, state.choice)) {
          setState({ loading: false, error: "" })
          return
        }
        setState({ loading: true, error: "" })
        void decodeWallpaperChoice(choice, read, controller.signal)
          .then((frame) => {
            if (controller.signal.aborted || disposed) {
              URL.revokeObjectURL(frame.url)
              return
            }
            frames.commit(frame, choice, untrack(transition))
          })
          .catch((error: unknown) => {
            if (!controller.signal.aborted && !disposed) {
              setState({ loading: false, error: errorMessage(error) })
            }
          })
      },
    ),
  )

  return state
}

export type WallpaperThumbnailState = {
  url: string
  width: number
  height: number
  loading: boolean
  error: string
}

export function createWallpaperThumbnail(
  selected: Accessor<WallpaperChoice | undefined>,
  cache: ThumbnailCache,
): WallpaperThumbnailState {
  const [state, setState] = createStore<WallpaperThumbnailState>({
    url: "",
    width: 0,
    height: 0,
    loading: false,
    error: "",
  })
  const source = imageSource(selected)

  createRenderEffect(() => {
    const choice = source()
    let active = true
    let lease: ThumbnailLease | undefined
    onCleanup(() => {
      active = false
      lease?.release()
    })
    setState({ url: "", width: 0, height: 0, loading: choice !== undefined, error: "" })
    if (!choice) {
      return
    }
    const fail = (error: unknown) => {
      if (active) {
        setState({ loading: false, error: errorMessage(error) })
      }
    }
    try {
      lease = cache.acquire(choice)
      if (lease.value) {
        setState({ ...lease.value, loading: false })
        return
      }
      void lease.ready.then(
        (thumbnail) => {
          if (active) {
            setState({ ...thumbnail, loading: false })
          }
        },
        fail,
      )
    } catch (error) {
      fail(error)
    }
  })

  return state
}
