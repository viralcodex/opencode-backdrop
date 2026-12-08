# Changelog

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
