# Changelog

## 0.5.2

- Keep the right side panel (`Context`, `Changes`, `Files`, `Browser`, `Terminal`, and the empty launcher) plain by clipping the wallpaper at the dark gutter between the main section and the side panel, including in shared side panel mode (`general.sharedSidePanel`) where `Layout.RegionOpen()` only reports per-session state.
- Remove dark anti-aliasing halos around thin text and icons over bright wallpaper areas by re-compositing `bg-base`-adjacent fringes over the wallpaper while keeping cards and sidebars opaque.
- Simplify the Home/Draft wordmark span check and make the 16-tap blur loop branchless so cold Apple Metal shader compilation finishes in ~0.4s instead of stalling.

## 0.5.1

- Add a Wallpaper blur slider (0 to 20px) under Settings > Wallpapers > Appearance, using a 17-tap Vogel disk Gaussian blur in the content shader with zero extra texture taps when blur is 0 or on opaque UI pixels.
- Keep the `/wallpaper` picker dialog open when selecting a wallpaper or toggling wallpapers on/off (`Escape` or **Wallpaper settings** still closes it), and open the picker directly on Enter from a partial `/wal` slash match instead of autocompleting `/wallpaper `.
- Raise live HTML and video wallpaper streaming from 960px to 1280px (720p).
- Downscale all gallery thumbnails to 360px (macOS `/usr/bin/sips` JPEG for rasters, `width`/`height` rewrite for SVGs including `viewBox`-only SVGs, and `maxSize: 360` on all platforms), key refcounts by short IDs instead of base64 strings, recover evicted handles automatically, and release gallery thumbnail GPU textures when leaving Settings.
- Paginate the expanded Settings gallery at 11 wallpapers + `+ Add image` per page (`←` / `1 / N` / `→` / `Show less`) and prune off-page handles before loading the active page, keeping live handles capped at 12 so large folders never trigger host image eviction.
- Add a close (`x`) button to the gallery warning banner so catalog file errors can be dismissed until a new error appears.
- Drop the duplicate stdin JSON-RPC `init` handshake in favor of `argv[2]`, and deduplicate WGSL shader span helpers and Settings UI builders.

## 0.5.0

- Migrate from the legacy Electron Desktop GUI bundle to a native OpenCode (Rune) plugin (`plugin.toml`, contract 1.22, requiring OpenCode 2.6.4 or later). Older Electron users stay on `#v0.4.0`.
- Render static and live wallpapers through a `"content"` WGSL shader driven by theme uniforms (`bg-base`, `surface-1`, `text-strong`) instead of sampled gutter pixels, eliminating scroll flickers, text-masking artifacts, and washed-out home tinting.
- Keep the sidebar plain with an exact `bg-base` cutoff and a `"sidebar"` guard shader so hovered rows and AMOLED sidebars never mask or brighten.
- Brighten the Home/Draft `opencode` wordmark over dark wallpapers using continuous stroke-span checks that leave `1px` borders, `18x18pt` project icons, and `surface-1` composer cards untouched.
- Stream live HTML, MP4, WebM, and animated GIF/APNG/WebP wallpapers from a loopback helper at up to 60 fps (`16ms` pacing with 1-frame-pipelined screencast acknowledgements), blocking external document navigation via CDP `Fetch.enable`.
- Drop the legacy Electron renderer, browser/storage harnesses, `vite`, `solid-js`, `playwright-core`, and `effect`, cutting source lines by 64% and the helper bundle from 114 KB to 36.7 KB.
- Reject files or directories swapped for escaping symlinks during folder scans and extend ESLint coverage to `src/init.js`, `src/app.js`, `src/main/helper.ts`, and `src/main/live.ts`.

## 0.4.0

- Keep the rest of the upload gallery when one stored upload is corrupt. Existing uploads are never trimmed on upgrade; the 32-upload / 32 MiB limit applies only to new uploads.
- Show a clear error for invalid or relative folder paths and for unreadable wallpaper folders, and warn when a folder exceeds the 2,000-file limit instead of silently dropping files.
- Follow symlinks only inside the wallpaper folder, keep folder watching working when an alias moves to another directory, and report watcher errors that happen during a scan.
- Scope media URLs to a single wallpaper version, stop cross-origin reads of HTML wallpapers, and cancel media requests when the window closes.
- Tear down failed or timed-out videos and HTML wallpapers cleanly so focus changes no longer remount a broken wallpaper. Editing a wallpaper's poster now refreshes its preview and thumbnail.
- Fix uploads cancelling themselves, keep sticky headers aligned after a panel is hidden and shown, and show translated error messages.
- Match picker searches on whole characters, so emoji and accented titles are found reliably.
- Reorganise the source and add strict TypeScript and lint checks with isolated browser tests.

## 0.3.1

- Resume videos and restart HTML wallpapers after focus or visibility interruptions without changing the selected wallpaper. HTML simulation state resets on recovery; sandbox restrictions stay unchanged.
- Fix a catalog refresh-completion race and simplify thumbnail ownership, header alignment, gallery controls and styles.
- Consolidate overlapping tests and verify folder deletion/recreation under Desktop's Node runtime, including direct folders, aliases and atomic replacements.

## 0.3.0

- Add muted, looping MP4 and WebM wallpapers, animated GIF and APNG uploads, and self-contained HTML wallpapers.
- Add Static and Live gallery filters, live indicators, and hover or keyboard-focus previews.
- Keep gallery thumbnails still until previewed. Support companion poster images for HTML and video wallpapers.
- Serve video and HTML from a token-protected loopback endpoint with video byte-range support. Images and HTML retain the 8 MiB limit; videos allow up to 256 MiB.
- Sandbox HTML scripts and block external asset loading and fetch requests. Only use trusted HTML; the sandbox is not a network firewall.
- Include live wallpapers in slideshow order. Video and HTML switch instantly; fades remain available between images.
- Add compatibility with OpenCode 2.4.x from 2.4.3.
- Preserve existing uploaded wallpapers, selections, and appearance preferences.
- Recover folder watching when a deleted folder reappears during a scan.

## 0.2.0

- Add wallpaper slideshows with configurable display time and image fades.
