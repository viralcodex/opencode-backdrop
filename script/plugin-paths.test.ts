import { expect, test } from "bun:test"
import { runePluginsDir } from "./plugin-paths"

const cases: [string, NodeJS.Platform, string, NodeJS.ProcessEnv, string][] = [
  ["stable macOS profile", "darwin", "/Users/test", {},
    "/Users/test/Library/Application Support/rune-opencode.stable/plugins"],
  ["isolated Rune directories", "darwin", "/Users/test", { RUNE_DIRS_ROOT: "/scratch" },
    "/scratch/data/rune-opencode/plugins"],
  ["Linux XDG data", "linux", "/home/test", { XDG_DATA_HOME: "/data" }, "/data/rune-opencode.stable/plugins"],
  ["Linux default", "linux", "/home/test", {}, "/home/test/.local/share/rune-opencode.stable/plugins"],
  ["Windows roaming data", "win32", "/users/test", { APPDATA: "/roaming" }, "/roaming/rune-opencode.stable/plugins"],
]
for (const [name, platform, home, env, expected] of cases) {
  test(`Rune installation uses ${name}`, () => {
    expect(runePluginsDir({ platform, home, env })).toBe(expected)
  })
}
