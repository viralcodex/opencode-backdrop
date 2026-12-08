import { expect, test } from "bun:test"
import { initial } from "../shared/preferences"
import { wallpaperBackground, wallpaperMediaBaseStyle, wallpaperPanels, wallpaperVariableStyle } from "./style"

test("scopes wallpaper variables to panels and withdraws styles when disabled or unavailable", () => {
  const settings = { ...initial, enabled: true, tint: 55, fit: "contain" as const }
  const css = wallpaperVariableStyle(settings, "blob:wallpaper")
  expect(css).toContain(`${wallpaperPanels} {`)
  expect(css).toContain('--wallpaper-image: url("blob:wallpaper")')
  expect(css).toContain("--wallpaper-fit: contain")
  expect(wallpaperVariableStyle({ ...settings, enabled: false }, "blob:wallpaper")).toBe("")
  expect(wallpaperVariableStyle(settings, "")).toBe("")
  expect(wallpaperMediaBaseStyle).toContain(".opencode-wallpaper-media")
  expect(wallpaperMediaBaseStyle).toContain("pointer-events: none")
})

test("computes tint, brightness, and filter CSS variables including zero tint and disabled state", () => {
  const settings = { ...initial, enabled: true, tint: 0, brightness: 150 }
  expect(wallpaperBackground(settings, "blob:wallpaper")).toEqual({
    "--wallpaper-image": 'url("blob:wallpaper")',
    "--wallpaper-fit": "cover",
    "--wallpaper-tint": "color-mix(in srgb, var(--v2-background-bg-base) 0%, transparent)",
    "--wallpaper-filter": "brightness(150%) contrast(85%) saturate(90%)",
  })
  expect(wallpaperBackground({ ...settings, enabled: false }, "blob:wallpaper")["--wallpaper-image"]).toBe("none")
  expect(wallpaperBackground({ ...settings, enabled: false }, "blob:wallpaper")["--wallpaper-filter"]).toBe("none")
  expect(wallpaperBackground(settings, "")["--wallpaper-tint"]).toBe("transparent")
  expect(wallpaperBackground(settings, "")["--wallpaper-filter"]).toBe("none")
})
