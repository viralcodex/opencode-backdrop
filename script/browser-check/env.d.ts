declare module "@wallpaper-built-gui" {
  import type { Plugin } from "@opencode/plugin/gui"
  export function loadBuiltGui(requireModule: (name: string) => unknown): {
    default: Plugin.Definition
  }
}
