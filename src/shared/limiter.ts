import { abortReason, WallpaperError } from "./wallpaper-error"

type Waiter = {
  resolve: () => void
  reject: (reason: unknown) => void
  signal: AbortSignal
  onAbort: () => void
}

export interface ConcurrencyLimiterOptions {
  maxQueue?: number
}

export interface ConcurrencyLimiter {
  run<T>(task: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T>
}

export function createConcurrencyLimiter(
  limit: number,
  options: ConcurrencyLimiterOptions = {},
): ConcurrencyLimiter {
  const maxConcurrent = Math.max(1, limit)
  const maxQueue = options.maxQueue ?? Number.POSITIVE_INFINITY
  let active = 0
  const queue: Waiter[] = []

  function release(): void {
    active = Math.max(0, active - 1)
    const next = queue.shift()
    if (!next) {
      return
    }
    next.signal.removeEventListener("abort", next.onAbort)
    active++
    next.resolve()
  }

  async function acquire(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (active < maxConcurrent) {
      active++
      return
    }
    if (queue.length >= maxQueue) {
      throw new WallpaperError("media.busy")
    }
    await new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        signal,
        onAbort() {
          const index = queue.indexOf(waiter)
          if (index !== -1) {
            queue.splice(index, 1)
          }
          reject(abortReason(signal))
        },
      }
      signal.addEventListener("abort", waiter.onAbort, { once: true })
      queue.push(waiter)
    })
  }

  return {
    async run<T>(task: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
      const effectiveSignal = signal ?? new AbortController().signal
      await acquire(effectiveSignal)
      try {
        effectiveSignal.throwIfAborted()
        return await task(effectiveSignal)
      } finally {
        release()
      }
    },
  }
}
