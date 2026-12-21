import { homedir } from "node:os"
import path from "node:path"

export interface RunePathOptions {
  platform: NodeJS.Platform
  home: string
  env: NodeJS.ProcessEnv
}

export function runePluginsDir({ platform, home, env }: RunePathOptions = {
  platform: process.platform, home: homedir(), env: process.env,
}): string {
  const override = env["RUNE_DIRS_ROOT"]
  if (override) {
    return path.join(override, "data", "rune-opencode", "plugins")
  }
  const appDir = "rune-opencode.stable"
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", appDir, "plugins")
  }
  if (platform === "win32") {
    return path.join(env["APPDATA"] ?? path.join(home, "AppData", "Roaming"), appDir, "plugins")
  }
  return path.join(env["XDG_DATA_HOME"] ?? path.join(home, ".local", "share"), appDir, "plugins")
}
