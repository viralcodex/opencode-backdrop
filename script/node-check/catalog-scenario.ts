import assert from "node:assert/strict"
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createCatalog } from "../../src/main/catalog"

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'

async function runScenario(useAlias: boolean): Promise<void> {
  const temporary = path.join(os.tmpdir(), "opencode")
  await mkdir(temporary, { recursive: true })
  const directory = await mkdtemp(path.join(temporary, "wallpaper-node-test-"))
  const target = path.join(directory, "target")
  const aliases = path.join(directory, "aliases")
  const alias = path.join(aliases, "alias")

  let notify = () => undefined
  const catalog = createCatalog(useAlias ? alias : target, () => {
    notify()
  })

  const waitFor = (predicate: () => boolean): Promise<void> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Filesystem event did not update the catalog: ${JSON.stringify(catalog.state())}`))
      }, 5000)
      notify = () => {
        if (!predicate()) {
          return undefined
        }
        clearTimeout(timer)
        resolve()
        return undefined
      }
      notify()
    })

  try {
    await mkdir(target)
    if (useAlias) {
      await mkdir(aliases)
      await symlink(target, alias, process.platform === "win32" ? "junction" : "dir")
    }
    await writeFile(path.join(target, "before.svg"), svg)
    assert.equal(await catalog.refresh(), true)
    assert.equal(catalog.state().images.length, 1)

    for (const atomic of [false, true]) {
      const removed = waitFor(() => catalog.state().images.length === 0 && catalog.state().error.includes("ENOENT"))
      await rm(target, { recursive: true })
      await removed

      const restored = waitFor(
        () => !catalog.state().error && catalog.state().images.some((image) => image.title === "restored"),
      )
      const replacement = atomic ? path.join(directory, "replacement") : target
      await mkdir(replacement)
      await writeFile(path.join(replacement, "restored.svg"), svg)
      if (atomic) {
        await rename(replacement, target)
      }
      await restored

      const first = catalog.state().images[0]
      assert.ok(first, "Restored wallpaper image is missing")
      assert.ok((await catalog.read(first)).includes(Buffer.from(svg).toString("base64")))

      const changed = waitFor(() => catalog.state().images.length === 2)
      await writeFile(path.join(target, "another.svg"), svg)
      await changed
      assert.deepEqual(
        catalog.state().images.map((image) => image.title),
        ["another", "restored"],
      )
    }

    catalog.dispose()
    assert.equal(await catalog.refresh(), false)
  } finally {
    catalog.dispose()
    await rm(directory, { recursive: true, force: true })
  }
}

for (const useAlias of [false, true]) {
  await runScenario(useAlias)
}

console.log(
  "Node catalog passed: direct folders and symlink targets, deletion, normal/atomic recreation, subsequent changes, reads, and disposal.",
)
