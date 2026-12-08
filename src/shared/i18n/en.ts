import type { Params } from "@opencode/plugin/gui"
import { maxImageMiB, maxVideoMiB, slideshowMaxSeconds, slideshowMinSeconds } from "../contract"

const en = {
  title: "Wallpapers",
  description: "Backdrops that suit your style",
  "enabled.title": "Show wallpaper",
  "preset.title": "Choose a wallpaper",
  "gallery.showMore": "Show more",
  "gallery.showLess": "Show less",
  "gallery.filter": "Wallpaper type",
  "gallery.all": "All wallpapers",
  "gallery.static": "Static",
  "gallery.live": "Live",
  "gallery.empty": "No wallpapers match this filter.",
  "picker.title": "Choose wallpaper",
  "picker.description": "Choose a background without leaving the conversation.",
  "picker.search": "Search wallpapers",
  "picker.empty": "No matching wallpapers.",
  "picker.disable": "Turn wallpaper off",
  "picker.enable": "Turn wallpaper on",
  "picker.settings": "Wallpaper settings",
  "folders.title": "Wallpaper folder",
  "folders.description":
    "Images and self-contained HTML up to {{maxImageMiB}} MiB. MP4 and WebM up to {{maxVideoMiB}} MiB. Includes subfolders.",
  "folders.choose": "Change folder",
  "folders.changeError": "The wallpaper folder could not be changed.",
  "folders.invalidPath": "The wallpaper folder must use an absolute path.",
  "folders.notDirectory": "The selected path is not an accessible folder.",
  "folders.unavailable": "Wallpaper folders are unavailable.",
  "folders.truncated": "The wallpaper folder exceeded the scan limit. Some files were skipped.",
  "folders.missing":
    "The selected wallpaper file is missing or unreadable. Choose another wallpaper or restore the file.",
  "image.choose": "Add image",
  "image.remove": "Remove wallpaper",
  "image.loading": "Reading image...",
  "image.unavailable": "Unavailable",
  "image.live": "Live wallpaper",
  "image.custom": "Custom image",
  "image.typeError": "Choose a PNG, JPEG, WebP, GIF or APNG image.",
  "image.sizeError": "Choose a non-empty image or HTML file up to {{maxImageMiB}} MiB.",
  "image.videoSizeError": "Choose a non-empty video up to {{maxVideoMiB}} MiB.",
  "image.dimensionsError": "Choose an image within the supported pixel size limit.",
  "image.timeoutError": "The wallpaper took too long to load. Try another file.",
  "image.readError": "The wallpaper could not be read. Try another file.",
  "image.decodeError": "The file is not a readable image or supported video. Try another file.",
  "image.missing": "The selected wallpaper is missing or has changed.",
  "image.changed": "The selected wallpaper has changed. Refresh the gallery.",
  "image.useMediaUrl": "Use the wallpaper media URL.",
  "image.duplicateName": "A wallpaper with this name is already available.",
  "image.duplicateImage": "This image is already added, even if its filename is different.",
  "image.uploadLimitError": "Remove an uploaded wallpaper before adding another.",
  "media.unavailable": "Wallpaper media server is unavailable.",
  "media.busy": "Too many wallpaper media requests are active.",
  "tint.title": "Wallpaper tint",
  "tint.description": "Theme-colored shade over the image. More tint improves text contrast.",
  "brightness.title": "Wallpaper brightness",
  "brightness.description": "Adjust the image brightness without changing text or controls.",
  "fit.title": "Image fit",
  "fit.cover": "Fill background",
  "fit.contain": "Show whole image",
  "slideshow.title": "Wallpaper slideshow",
  "slideshow.description": "Cycle through all wallpapers in gallery order. Add at least two wallpapers to start.",
  "transition.title": "Wallpaper transition",
  "transition.description":
    "Fade applies between images and respects reduced-motion settings. Video and HTML switch instantly.",
  "transition.none": "None",
  "transition.fade": "Fade",
  "duration.title": "Display time",
  "duration.description": "Seconds each wallpaper stays on screen ({{min}} - {{max}}).",
} as const satisfies Readonly<Record<string, string>>

export type MessageKey = keyof typeof en
export type Translator = (key: MessageKey, params?: Params) => string

const defaultMessageParams: Readonly<Partial<Record<MessageKey, Params>>> = {
  "folders.description": { maxImageMiB, maxVideoMiB },
  "image.sizeError": { maxImageMiB },
  "image.videoSizeError": { maxVideoMiB },
  "duration.description": { min: slideshowMinSeconds, max: slideshowMaxSeconds },
}

export function createTranslator(source: { t(key: string, params?: Params): string }): Translator {
  return (key, params) => {
    const defaults = defaultMessageParams[key]
    if (!defaults && !params) {
      return source.t(key)
    }
    return source.t(key, { ...defaults, ...params })
  }
}

export default en
