import { stat } from "node:fs/promises"
import type { IpcProvider, Plugin } from "@opencode/plugin/gui"
import { Schema } from "effect"
import { createCatalog, wallpaperFolder, wallpaperFolderLabel, type WallpaperCatalog } from "./catalog"
import { Catalog } from "../shared/contract"
import { createWallpaperMediaServer } from "./media-server"
import { WallpaperError } from "../shared/wallpaper-error"

export type MainContext = Parameters<Plugin.MainSetup>[0]

function resolveInitialFolder(
  stored: string,
  options: MainContext["options"],
): { folder: string; configError: string } {
  const configuredOption = options["folder"] ?? options["folders"]
  const candidate = stored || configuredOption
  try {
    return { folder: wallpaperFolder(candidate), configError: "" }
  } catch {
    return { folder: "", configError: "folders.invalidPath" }
  }
}

async function verifyAccessibleDirectory(folderPath: string): Promise<void> {
  try {
    const info = await stat(folderPath)
    if (!info.isDirectory()) {
      throw new WallpaperError("folders.notDirectory")
    }
  } catch (error) {
    if (error instanceof WallpaperError) {
      throw error
    }
    throw new WallpaperError("folders.notDirectory", { cause: error })
  }
}

function createOperationQueue() {
  let chain = Promise.resolve()
  return function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = chain.then(operation, operation)
    chain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }
}

function formatCatalogState(
  catalog: WallpaperCatalog,
  configError: string,
): typeof Catalog.spec.state.Type {
  const catalogState = catalog.state()
  const folderLabel = wallpaperFolderLabel(catalogState.folder)
  if (!configError) {
    return { ...catalogState, folderLabel }
  }
  return {
    ...catalogState,
    folderLabel,
    ready: true,
    error: configError,
    folderError: configError,
  }
}

export async function setupMain(ctx: MainContext): Promise<void> {
  ctx.signal.throwIfAborted()
  const folderStore = ctx.storage.store("folder", { schema: Schema.String, initial: "" })
  const initial = resolveInitialFolder(folderStore.value, ctx.options)
  let configError = initial.configError
  let lastLoggedError = ""
  const providerRef: { current: IpcProvider<typeof Catalog.spec> | undefined } = { current: undefined }
  let catalog: WallpaperCatalog = createCatalog(initial.folder, () => {
    notifyChanged()
  })
  ctx.onCleanup(() => {
    catalog.dispose()
  })

  const currentState = () => formatCatalogState(catalog, configError)

  function notifyChanged(): void {
    const error = currentState().error
    if (error && error !== lastLoggedError) {
      ctx.log.write("error", "wallpaper folder scan failed", { error })
    }
    lastLoggedError = error
    providerRef.current?.changed()
  }

  const media = await createWallpaperMediaServer(
    (request, signal) => catalog.openMedia(request, signal),
    {
      onError(error) {
        ctx.log.write("warn", "wallpaper media request failed", { error: String(error) })
      },
    },
  )
  ctx.onCleanup(() => {
    media.dispose()
  })
  ctx.signal.throwIfAborted()

  const serialize = createOperationQueue()
  providerRef.current = ctx.provide(Catalog, {
    state: currentState,
    refresh: () => serialize(() => catalog.refresh()),
    setFolder(value, caller) {
      return serialize(async () => {
        caller.signal.throwIfAborted()
        ctx.signal.throwIfAborted()
        const selected = wallpaperFolder(value)
        await verifyAccessibleDirectory(selected)
        caller.signal.throwIfAborted()
        ctx.signal.throwIfAborted()
        folderStore.set(selected)
        configError = ""
        const previous = catalog
        catalog = createCatalog(selected, notifyChanged)
        previous.dispose()
        notifyChanged()
        return catalog.refresh()
      })
    },
    read: (request, caller) => catalog.read(request, AbortSignal.any([caller.signal, ctx.signal])),
    source(request, caller) {
      caller.signal.throwIfAborted()
      ctx.signal.throwIfAborted()
      return media.source(request)
    },
  })

  if (configError) {
    notifyChanged()
    return
  }
  await serialize(() => catalog.refresh())
}
