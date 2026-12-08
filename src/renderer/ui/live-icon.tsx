import type { JSX } from "solid-js"

export function WallpaperLiveIcon(props: { label: string }): JSX.Element {
  return (
    <svg
      class="opencode-wallpaper-live-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      role="img"
      aria-label={props.label}
    >
      <title>{props.label}</title>
      <path d="M9 9.003a1 1 0 0 1 1.517-.859l4.997 2.997a1 1 0 0 1 0 1.718l-4.997 2.997A1 1 0 0 1 9 14.996z" />
      <circle cx="12" cy="12" r="10" />
    </svg>
  )
}
