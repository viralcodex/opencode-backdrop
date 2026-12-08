import { Plugin } from "@opencode/plugin/gui"
import { setupWindow } from "./renderer/setup"
import { wallpaperPlugin } from "./shared/definition"

export default Plugin.define({
  ...wallpaperPlugin,
  async main(ctx) {
    const { setupMain } = await import("./main/index")
    await setupMain(ctx)
  },
  setup(ctx) {
    setupWindow(ctx)
  },
})
