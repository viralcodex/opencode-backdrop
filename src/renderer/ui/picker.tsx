import {
  batch,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onMount,
  Show,
  untrack,
  type Accessor,
  type JSX,
} from "solid-js"
import { usePlugin, type SelectOptions } from "@opencode/plugin/gui"
import { createTranslator, type Translator } from "../../shared/i18n/en"
import { WallpaperLiveIcon } from "./live-icon"

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })

function graphemes(text: string): string[] {
  const result: string[] = []
  for (const segment of graphemeSegmenter.segment(text.normalize("NFC").toLocaleLowerCase())) {
    result.push(segment.segment)
  }
  return result
}

export function matchesSubsequence(title: string, query: string): boolean {
  const needle = graphemes(query.trim())
  if (needle.length === 0) {
    return true
  }
  const haystack = graphemes(title)
  let matched = 0
  for (const cluster of haystack) {
    if (cluster === needle[matched]) {
      matched++
      if (matched === needle.length) {
        return true
      }
    }
  }
  return false
}

function isModifiedKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.altKey || event.ctrlKey || event.metaKey
}

function arrowStep(key: string): number {
  if (key === "ArrowDown") {
    return 1
  }
  if (key === "ArrowUp") {
    return -1
  }
  return 0
}

function moveActiveRow(options: {
  step: number
  count: number
  list: HTMLDivElement | undefined
  setActive: (update: (index: number) => number) => void
  activeRow: () => HTMLElement | null
}): void {
  const { step, count, list, setActive, activeRow } = options
  setActive((index) => (index + step + count) % count)
  const targetRow = activeRow()
  targetRow?.scrollIntoView({ block: "nearest" })
  if (list?.contains(document.activeElement)) {
    targetRow?.focus()
  }
}

function handlePickerNavigation(options: {
  event: KeyboardEvent
  search: HTMLInputElement | undefined
  list: HTMLDivElement | undefined
  rows: readonly { title: string; value: string }[]
  active: Accessor<number>
  setActive: (update: (index: number) => number) => void
  activeRow: () => HTMLElement | null
  onSelect: (choice: string) => void
}): void {
  const { event, search, list, rows, active, setActive, activeRow, onSelect } = options
  if (isModifiedKey(event)) {
    return
  }
  if (event.key === "Enter" && event.target === search) {
    event.preventDefault()
    const selected = rows[active()]
    if (selected) {
      onSelect(selected.value)
    }
    return
  }
  const step = arrowStep(event.key)
  if (step === 0 || rows.length === 0) {
    return
  }
  event.preventDefault()
  moveActiveRow({ step, count: rows.length, list, setActive, activeRow })
}

function PickerFooter(props: {
  enabled: boolean
  hasOptions: boolean
  t: Translator
  onToggle(): void
  onOpenSettings(): void
}) {
  const ctx = usePlugin()
  return (
    <div class="opencode-wallpaper-picker-footer">
      <ctx.ui.Button
        disabled={!props.enabled && !props.hasOptions}
        onClick={() => {
          props.onToggle()
        }}
      >
        {props.t(props.enabled ? "picker.disable" : "picker.enable")}
      </ctx.ui.Button>
      <ctx.ui.Button
        onClick={() => {
          props.onOpenSettings()
        }}
      >
        {props.t("picker.settings")}
      </ctx.ui.Button>
    </div>
  )
}

function PickerOptionList(props: {
  id: string
  title: string
  rows: readonly { title: string; value: string }[]
  active: number
  t: Translator
  isLive: (choice: string) => boolean
  onListRef: (element: HTMLDivElement) => void
  onActivate: (index: number) => void
  onSelect: (choice: string) => void
}) {
  return (
    <div
      ref={(element) => {
        props.onListRef(element)
      }}
      id={`${props.id}-list`}
      class="opencode-wallpaper-picker-list"
      data-scrollable
      role="listbox"
      aria-label={props.title}
    >
      <For each={props.rows}>
        {(option, index) => (
          <button
            id={`${props.id}-${index()}`}
            type="button"
            role="option"
            class="opencode-wallpaper-picker-choice"
            tabIndex={-1}
            aria-selected={props.active === index()}
            aria-label={option.title}
            aria-description={props.isLive(option.value) ? props.t("image.live") : undefined}
            onPointerMove={() => {
              props.onActivate(index())
            }}
            onFocus={() => {
              props.onActivate(index())
            }}
            onClick={() => {
              props.onSelect(option.value)
            }}
          >
            <span class="opencode-wallpaper-caption">
              <span dir="auto">{option.title}</span>
              <Show when={props.isLive(option.value)}>
                <WallpaperLiveIcon label={props.t("image.live")} />
              </Show>
            </span>
          </button>
        )}
      </For>
      <Show when={props.rows.length === 0}>
        <div role="status" class="opencode-wallpaper-picker-empty">
          {props.t("picker.empty")}
        </div>
      </Show>
    </div>
  )
}

export interface WallpaperPickerProps {
  options: SelectOptions<string>
  enabled: Accessor<boolean>
  isLive: (choice: string) => boolean
  onToggle: (enabled: boolean) => void
  onSelect: (choice: string) => void
  onOpenSettings: () => void
}

function PickerSearchInput(props: {
  id: string
  activeIndex: number
  hasRows: boolean
  placeholder: string | undefined
  query: string
  t: Translator
  onInputRef(element: HTMLInputElement): void
  onQueryChange(value: string): void
}) {
  return (
    <input
      ref={(element) => {
        props.onInputRef(element)
      }}
      type="search"
      role="combobox"
      class="opencode-wallpaper-picker-search"
      aria-label={props.t("picker.search")}
      aria-controls={`${props.id}-list`}
      aria-expanded={true}
      aria-autocomplete="list"
      aria-activedescendant={props.hasRows ? `${props.id}-${props.activeIndex}` : undefined}
      placeholder={props.placeholder}
      value={props.query}
      onInput={(event) => {
        props.onQueryChange(event.currentTarget.value)
      }}
    />
  )
}

function createPickerState(options: Accessor<SelectOptions<string>>) {
  const [query, setQuery] = createSignal("")
  const initialIndex = untrack(() => {
    const current = options()
    return Math.max(0, current.options.findIndex((option) => option.value === current.current))
  })
  const [active, setActive] = createSignal(initialIndex)
  const rows = createMemo(() => {
    const needle = query().trim()
    const all = options().options
    return needle ? all.filter((option) => matchesSubsequence(option.title, needle)) : all
  })
  return { query, setQuery, active, setActive, rows }
}

export function WallpaperPicker(props: WallpaperPickerProps): JSX.Element {
  const ctx = usePlugin()
  const t = createTranslator(ctx)
  const state = createPickerState(() => props.options)
  const id = createUniqueId()
  let search: HTMLInputElement | undefined
  let list: HTMLDivElement | undefined

  const activeRow = () => document.getElementById(`${id}-${state.active()}`)

  onMount(() => {
    search?.focus()
    activeRow()?.scrollIntoView({ block: "nearest" })
  })

  const onQueryChange = (nextQuery: string) => {
    batch(() => {
      state.setQuery(nextQuery)
      state.setActive(0)
    })
    if (list) {
      list.scrollTop = 0
    }
  }

  return (
    <ctx.ui.Dialog
      title={props.options.title}
      size="large"
      footer={
        <PickerFooter
          enabled={props.enabled()}
          hasOptions={props.options.options.length > 0}
          t={t}
          onToggle={() => { props.onToggle(!props.enabled()) }}
          onOpenSettings={() => { props.onOpenSettings() }}
        />
      }
    >
      <div
        class="opencode-wallpaper-picker"
        onKeyDown={(event) => {
          handlePickerNavigation({
            event,
            search,
            list,
            rows: state.rows(),
            active: state.active,
            setActive: state.setActive,
            activeRow,
            onSelect: (choice) => { props.onSelect(choice) },
          })
        }}
      >
        <PickerSearchInput
          id={id}
          activeIndex={state.active()}
          hasRows={state.rows().length > 0}
          placeholder={props.options.placeholder}
          query={state.query()}
          t={t}
          onInputRef={(element) => { search = element }}
          onQueryChange={onQueryChange}
        />
        <PickerOptionList
          id={id}
          title={props.options.title}
          rows={state.rows()}
          active={state.active()}
          t={t}
          isLive={(choice) => props.isLive(choice)}
          onListRef={(element) => { list = element }}
          onActivate={(index) => { state.setActive(index) }}
          onSelect={(choice) => { props.onSelect(choice) }}
        />
      </div>
    </ctx.ui.Dialog>
  )
}
