import { afterEach } from "bun:test"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

export async function expectRejection(promise: Promise<unknown>, expectedText?: string): Promise<Error> {
  const error = await promise.then((value: unknown) => {
    throw new Error(`Expected promise to reject, but it resolved with ${String(value)}`)
  }, (reason: unknown) => reason instanceof Error ? reason : new Error(String(reason)))
  if (expectedText !== undefined && !error.message.includes(expectedText)) {
    throw new Error(`Expected rejection message "${error.message}" to contain "${expectedText}"`)
  }
  return error
}

export function testResources() {
  const directories: string[] = []
  const resources: { dispose(): void }[] = []
  afterEach(async () => {
    for (const resource of resources.splice(0)) {
      resource.dispose()
    }
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
  })
  return {
    track: <T extends { dispose(): void }>(resource: T): T => {
      resources.push(resource)
      return resource
    },
    fixture: async (files: Record<string, string | Buffer> = {}): Promise<string> => {
      const directory = await realpath(await mkdtemp(path.join(tmpdir(), "opencode-wallpaper-test-")))
      directories.push(directory)
      await Promise.all(Object.entries(files).map(async ([name, contents]) => {
        const file = path.join(directory, name)
        await mkdir(path.dirname(file), { recursive: true })
        await Bun.write(file, contents)
      }))
      return directory
    },
  }
}
