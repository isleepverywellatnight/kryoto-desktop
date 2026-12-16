import { useEffect, useState } from 'react'
import { Dropdown, inputCls } from '@/ui'
import { call } from '@/lib/bridge'
import { isMacHost } from '@/lib/library'

/** `from`: Kryoto, Steam, Lutris, Heroic, Bottles or "this computer" (src-tauri compat.rs `source_of`). */
export type CompatTool = { name: string; path: string; kind: 'proton' | 'umu' | 'wine' | 'gptk' | 'crossover'; from?: string }

const KIND_LABEL: Record<CompatTool['kind'], string> = {
  proton: 'Proton',
  umu: 'umu',
  gptk: 'GPTK',
  crossover: 'CrossOver',
  wine: 'Wine',
}

const AUTO = '__auto__'
const CUSTOM = '__custom__'

/** Every Wine, GPTK, CrossOver and Proton build found on this computer, for the dropdowns. */
export function useCompatTools() {
  const [tools, setTools] = useState<CompatTool[] | null>(null)
  useEffect(() => {
    void call<CompatTool[]>('compat_tools')
      .then(setTools)
      .catch(() => setTools([]))
  }, [])
  return tools
}

/**
 * Compatibility-tool list: detected runtimes newest first, or a path of your
 * own. "Automatic" uses the first one found.
 */
export function CompatPicker({
  value,
  onChange,
  autoLabel = 'Automatic',
}: {
  value: string | null
  onChange: (v: string | null) => void
  autoLabel?: string
}) {
  const tools = useCompatTools()
  const known = tools?.some((t) => t.path === value)
  const [custom, setCustom] = useState(!!value && tools !== null && !known)
  /** Picked just now (not restored from a saved path): the field takes the cursor. */
  const [picked, setPicked] = useState(false)
  useEffect(() => {
    if (tools && value && !tools.some((t) => t.path === value)) setCustom(true)
  }, [tools, value])

  const mac = isMacHost()
  const first = tools?.[0]
  const options = [
    { value: AUTO, label: first ? `${autoLabel} (${first.name})` : autoLabel },
    ...(tools ?? []).map((t) => ({ value: t.path, label: t.name, hint: KIND_LABEL[t.kind] ?? 'Wine' })),
    { value: CUSTOM, label: 'Another one…' },
  ]
  const current = custom ? CUSTOM : value && known ? value : AUTO

  return (
    <div className="grid gap-2">
      <Dropdown
        label="Compatibility tool"
        value={current}
        options={options}
        onChange={(v) => {
          if (v === CUSTOM) {
            setPicked(true)
            return setCustom(true)
          }
          setCustom(false)
          onChange(v === AUTO ? null : v)
        }}
      />
      {custom ? (
        <input
          className={inputCls}
          autoFocus={picked}
          value={value ?? ''}
          placeholder={mac ? '/Applications/CrossOver.app or /path/to/wine64' : '/path/to/proton or /usr/bin/wine'}
          onChange={(e) => onChange(e.target.value || null)}
        />
      ) : null}
      {tools && tools.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {mac
            ? 'No Wine runtime found. Get a runtime above, or install CrossOver, Whisky, or Wine, then reopen this.'
            : 'No Proton or Wine found. Get Proton in Settings, Compatibility, then reopen this.'}
        </p>
      ) : null}
    </div>
  )
}
