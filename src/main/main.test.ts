import { afterEach, expect, test } from "bun:test"
import type { IpcImpl } from "@opencode/plugin/gui"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { Catalog } from "../shared/contract"
import { setupMain, type MainContext } from "./index"
import { expectRejection } from "../test-utils"

const directories: string[] = []
const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup()
  }
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

function createFakeMainContext(options: Record<string, unknown> = {}) {
  const controller = new AbortController()
  let storedFolder = ""
  let providedImpl: IpcImpl<typeof Catalog.spec> | undefined
  let changes = 0
  const logs: { level: string; message: string }[] = []

  const ctx = {
    signal: controller.signal,
    options,
    storage: {
      store() {
        return {
          get value() {
            return storedFolder
          },
          set(next: string) {
            storedFolder = next
          },
        }
      },
    },
    log: {
      write(level: string, message: string) {
        logs.push({ level, message })
      },
    },
    onCleanup(fn: () => void | Promise<void>) {
      cleanups.push(fn)
    },
    provide(_token: unknown, impl: IpcImpl<typeof Catalog.spec>) {
      providedImpl = impl
      return {
        changed() {
          changes++
        },
        emit() {
          return undefined
        },
        dispose() {
          return undefined
        },
      }
    },
  }

  return {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Test fake for setupMain.
    ctx: ctx as unknown as MainContext,
    getImpl: () => {
      if (!providedImpl) {
        throw new Error("Catalog IPC provider was not registered")
      }
      return providedImpl
    },
    getStoredFolder: () => storedFolder,
    getChanges: () => changes,
    logs,
    abort: () => {
      controller.abort()
    },
  }
}

test("degrades gracefully to folders.invalidPath for both relative paths and malformed option types", async () => {
  for (const badOption of ["relative/wallpapers", 123, []]) {
    const fake = createFakeMainContext({ folder: badOption })
    await setupMain(fake.ctx)
    const state = fake.getImpl().state(1)
    expect(state.ready).toBe(true)
    expect(state.folder).toBe("")
    expect(state.error).toBe("folders.invalidPath")
    expect(state.folderError).toBe("folders.invalidPath")
    expect(fake.getChanges()).toBeGreaterThan(0)
  }
})

test("setFolder rejects invalid paths without discarding the current catalog and serializes with refresh", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "opencode-wallpaper-main-"))
  directories.push(directory)
  await Bun.write(path.join(directory, "valid.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')

  const fake = createFakeMainContext({ folder: directory })
  await setupMain(fake.ctx)
  const impl = fake.getImpl()
  expect(impl.state(1).images.map((image) => image.title)).toEqual(["valid"])

  const caller = { window: 1, signal: new AbortController().signal }
  await expectRejection(Promise.resolve(impl.setFolder(path.join(directory, "does-not-exist"), caller)), "folders.notDirectory")
  await expectRejection(Promise.resolve(impl.setFolder("relative/path", caller)), "folders.invalidPath")

  expect(fake.getStoredFolder()).toBe("")
  expect(impl.state(1).images.map((image) => image.title)).toEqual(["valid"])

  const nextDirectory = await mkdtemp(path.join(tmpdir(), "opencode-wallpaper-main-next-"))
  directories.push(nextDirectory)
  await Bun.write(path.join(nextDirectory, "second.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')

  // Concurrent refresh + setFolder must serialize cleanly without hitting a disposed catalog.
  const [setOk, refreshOk] = await Promise.all([
    impl.setFolder(nextDirectory, caller),
    impl.refresh(undefined, caller),
  ])
  expect(setOk).toBe(true)
  expect(refreshOk).toBe(true)
  expect(fake.getStoredFolder()).toBe(nextDirectory)
  expect(impl.state(1).images.map((image) => image.title)).toEqual(["second"])
})
