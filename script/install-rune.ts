import { cp, lstat, mkdir, readlink, symlink } from "node:fs/promises"
import path from "node:path"
import { buildRunePlugin } from "./build-rune"
import { runePluginsDir } from "./rune-paths"

async function existing(target: string): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  try {
    return await lstat(target)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return undefined
    }
    throw error
  }
}

async function install(): Promise<void> {
  const copyMode = process.argv.includes("--copy")
  const dirIndex = process.argv.indexOf("--plugins-dir"), customDir = dirIndex === -1 ? undefined : process.argv[dirIndex + 1]
  if (dirIndex !== -1 && (!customDir || !path.isAbsolute(customDir))) {
    throw new Error("--plugins-dir requires an absolute plugins directory")
  }
  const builtDir = await buildRunePlugin(), pluginsDir = customDir ?? runePluginsDir(),
    destination = path.join(pluginsDir, "wallpaper")
  await mkdir(pluginsDir, { recursive: true })
  const info = await existing(destination)
  if (!copyMode && info?.isSymbolicLink() && path.resolve(pluginsDir, await readlink(destination)) === builtDir) {
    console.log(`Updated linked OpenCode plugin at ${destination}`)
    return
  }
  if (info) {
    throw new Error(`Refusing to replace an existing plugin at ${destination}. Use another --plugins-dir.`)
  }
  if (copyMode) {
    await cp(builtDir, destination, { recursive: true })
  } else {
    await symlink(builtDir, destination, process.platform === "win32" ? "junction" : "dir")
  }
  console.log(`${copyMode ? "Copied" : "Linked"} OpenCode (Rune) plugin at ${destination}`)
}

await install()
