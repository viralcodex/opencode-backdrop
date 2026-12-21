# OpenCode Backdrop

Local wallpapers for OpenCode Desktop (Rune and Electron)
<img alt="Wallpaper preview" src="https://github.com/user-attachments/assets/8d1626f2-7048-496c-8aa9-7745f19e1531" />

## Install
Add to your opencode rune plugins:

```sh
opencode plugin add 'github:viralcodex/opencode-backdrop#v0.5.2'
```

or

From this checkout with Bun 1.4.4, run:

```sh
bun install
bun run install:plugin
```

This builds `dist` and links it into the stable plugins directory (`~/Library/Application Support/rune-opencode.stable/plugins/wallpaper` on macOS.)

Open **Settings > Extensions > Plugins** and approve trust again on changes in the plugin.
The `./gui-experimental` export points to `dist/plugin.toml` (not an Electron bundle anymore).

Use `--plugins-dir /absolute/path/to/plugins` for another profile and `RUNE_DIRS_ROOT` for isolated development, or `--copy` to install a copy.

The installer refuses to replace unrelated plugins or copied installations.

### Note for OpenCode Electron users
ALl u guys still gotta use `opencode plugin add 'github:viralcodex/opencode-backdrop#v0.4.0'`.

## Use

Open **Settings > Wallpapers**, choose a folder or upload an image, then adjust tint, brightness, blur (0–20px), and fit.

Use `/wallpaper` in chat to switch wallpapers or turn them off. Pressing Enter on a partial `/wal` match opens the picker directly, and it stays open while you preview choices or toggle on/off (`Escape` closes it). Slideshow follows gallery order with an optional fade and a display time of 5–86400 seconds, defaulting to 60.

- Folders support PNG, JPEG, WebP, SVG, GIF, APNG, MP4, WebM and self-contained HTML, including subfolders.
- Uploads support PNG, JPEG, WebP, GIF and APNG. Add videos and HTML through the folder.
- Images and HTML must be non-empty and at most 8 MiB. Videos allow 256 MiB and loop muted.
- Static images load into the shader; gallery thumbnails are downscaled to 360px, paginated when expanded, and freed when leaving Settings.
- Live wallpapers stream from a hidden browser at up to 720p and ~60 fps.
  Use Chrome, Chromium, Edge or Brave, or set `OPENCODE_WALLPAPER_BROWSER` for another Chromium browser; otherwise the plugin uses a `.poster.*` image or the first frame.
- HTML has no network access or external assets. Use only trusted, self-contained wallpapers.
- Streaming pauses when the window is hidden. The browser quits a minute after the last live wallpaper stops.

### Permissions:

- `shaders` draws behind content while protecting the sidebar.
- `process` runs a Node.js or Bun helper for local files, and `network` provides loopback HTTP and WebSocket. 
- Settings and Automations stay plain.

## Development

```sh
bun run check        # Typecheck, lint, build, tests and package verification
bun run build        # Build dist
bun run test:plugin  # Installation paths and native plugin contract
bun run test:node    # Catalog behavior under Node.js
```
Preview with `opencode-desktop --plugin-dir dist --wallpaper-folder /path/to/wallpapers --wallpaper-preview <name>`.

Add tint with `--wallpaper-preview-tint <0-100>` and preview settings `--wallpaper-preview-settings 1` as needed.
