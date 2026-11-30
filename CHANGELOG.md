# Changelog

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
