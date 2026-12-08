import type { Toasts } from "@opencode/plugin/gui"

export interface WallpaperErrorReporter {
  (source: string, title: string, errors: readonly string[]): void
  retain(sources: readonly string[]): void
}

export function createWallpaperErrorReporter(toast: Pick<Toasts, "show">): WallpaperErrorReporter {
  const reported = new Map<string, Set<string>>()

  function report(source: string, title: string, errors: readonly string[]): void {
    const seen = reported.get(source) ?? new Set<string>()
    const current = new Set(errors.filter((error) => error.length > 0))
    const fresh = [...current].filter((error) => !seen.has(error))
    if (current.size > 0) {
      reported.set(source, current)
    } else {
      reported.delete(source)
    }
    if (fresh.length === 0) {
      return
    }
    toast.show({
      variant: "error",
      icon: "outline-photo",
      title,
      description: fresh.join("\n\n"),
    })
  }

  function retain(sources: readonly string[]): void {
    const active = new Set(sources)
    for (const source of reported.keys()) {
      if (!active.has(source)) {
        reported.delete(source)
      }
    }
  }

  return Object.assign(report, { retain })
}
