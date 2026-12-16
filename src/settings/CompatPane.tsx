import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, RefreshCw, Trash2 } from '@/ui/pixel-icons'
import { AsciiBar, Button, Caption, Check, Section } from '@/ui'
import { call, errorText, on } from '@/lib/bridge'
import { isMacHost } from '@/lib/library'
import type { Settings } from '@/lib/settings'
import { CompatPicker, type CompatTool } from '@/settings/CompatPicker'

type Status = {
  tools: (CompatTool & { managed?: boolean })[]
  umu: string | null
  mangohud: boolean
  gamemode: boolean
  rosetta?: boolean
  dxvk?: boolean
  d9vk?: boolean
}

type Progress = { step: string; fraction: number | null }

/** Is there anything on this computer that can run a Windows game? */
export const protonFound = () => call<Status>('compat_status').then((s) => s.tools.some((t) => t.kind !== 'umu'))

function toolSubtitle(t: CompatTool & { managed?: boolean }) {
  if (t.managed) return 'From Kryoto'
  if (t.from && t.from !== 'this computer') return `From ${t.from}`
  if (t.kind === 'crossover') return 'CrossOver'
  if (t.kind === 'gptk') return 'Game Porting Toolkit / Whisky'
  if (t.kind === 'proton') return 'From Steam'
  return 'Installed on this computer'
}

/**
 * Settings > Running games, for Windows games on Linux and macOS.
 */
export function CompatPane({ s, set }: { s: Settings; set: <K extends keyof Settings>(k: K, v: Settings[K]) => void }) {
  const [version, setVersion] = useState(0)
  const [status, setStatus] = useState<Status | null>(null)
  const mac = isMacHost()
  return (
    <>
      <ProtonSection defaultTool={s.defaultCompatTool} onDefaultTool={(tool) => set('defaultCompatTool', tool)} onStatus={setStatus} onChanged={() => setVersion((v) => v + 1)} />

      <Section title="Run Windows games with" hint="Each game can pick its own under Properties, Compatibility.">
        <CompatPicker key={version} value={s.defaultCompatTool} onChange={(v) => set('defaultCompatTool', v)} />
      </Section>

      <Section title="While playing">
        {mac ? (
          <div className="grid gap-3">
            <Check
              checked={s.macDxvk ?? true}
              onChange={(v) => set('macDxvk', v)}
              label="Translate DirectX 9 / 10 / 11 to Metal via DXVK & D9VK (recommended for Wine)"
            />
            <Check
              checked={s.macWined3dVulkan ?? true}
              onChange={(v) => set('macWined3dVulkan', v)}
              label="Route WineD3D fallback (DirectX 7–9) through Vulkan / MoltenVK instead of OpenGL"
            />
            <Check
              checked={s.macMsync ?? true}
              onChange={(v) => set('macMsync', v)}
              label="Use MSync for faster multi-threaded performance (CrossOver / Whisky / CX)"
            />
            <Check
              checked={s.macRosettaAvx ?? true}
              onChange={(v) => set('macRosettaAvx', v)}
              label="Advertise AVX / AVX2 CPU features under Rosetta 2 (for newer DX11/DX12 games)"
            />
            <Check
              checked={s.macMetalHud ?? false}
              onChange={(v) => set('macMetalHud', v)}
              label="Show Metal performance HUD (FPS & GPU stats)"
            />
          </div>
        ) : (
          <div className="grid gap-3">
            <Check
              checked={s.linuxMangohud && !!status?.mangohud}
              disabled={!status?.mangohud}
              onChange={(v) => set('linuxMangohud', v)}
              label={status?.mangohud ? 'Show frame rate and load (MangoHud)' : 'Show frame rate and load (install MangoHud first)'}
            />
            <Check
              checked={s.linuxGamemode && !!status?.gamemode}
              disabled={!status?.gamemode}
              onChange={(v) => set('linuxGamemode', v)}
              label={status?.gamemode ? 'Give games full speed (GameMode)' : 'Give games full speed (install GameMode first)'}
            />
            <Check
              checked={s.linuxFsr}
              onChange={(v) => set('linuxFsr', v)}
              label="Sharpen games played below your screen's resolution (FSR, Proton-GE only)"
            />
          </div>
        )}
      </Section>
    </>
  )
}

/** Compatibility runtime: what is here, and getting it (Proton on Linux; GPTK/Wine on macOS). */
export function ProtonSection({
  defaultTool,
  onDefaultTool,
  onStatus,
  onChanged,
}: {
  defaultTool: string | null
  onDefaultTool: (tool: string | null) => void
  onStatus?: (status: Status) => void
  onChanged?: () => void
}) {
  const [status, setStatusHere] = useState<Status | null>(null)
  const [busy, setBusy] = useState<Progress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const told = useRef({ onStatus, onChanged })
  told.current = { onStatus, onChanged }
  const mac = isMacHost()

  const refresh = useCallback(() => {
    const setStatus = (next: Status) => {
      setStatusHere(next)
      told.current.onStatus?.(next)
    }
    void call<Status>('compat_status')
      .then(setStatus)
      .catch(() => setStatus({ tools: [], umu: null, mangohud: false, gamemode: false, rosetta: true }))
    told.current.onChanged?.()
  }, [])

  useEffect(refresh, [refresh])
  useEffect(() => {
    // Gone before the listener is set up: it is taken down as it arrives.
    let off: (() => void) | undefined
    let cancelled = false
    void on<Progress>('compat-progress', (p) => !cancelled && setBusy(p))
      .then((fn) => (cancelled ? fn() : (off = fn)))
      .catch(() => {})
    return () => {
      cancelled = true
      off?.()
    }
  }, [])

  const install = async () => {
    setError(null)
    setBusy({ step: 'Starting', fraction: null })
    try {
      const tool = await call<CompatTool>('compat_install')
      if (!defaultTool || !status?.tools.some((t) => t.path === defaultTool)) onDefaultTool(tool.path)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
      refresh()
    }
  }

  const remove = async (tool: CompatTool) => {
    setError(null)
    try {
      await call('compat_remove', { path: tool.path })
      if (defaultTool === tool.path) onDefaultTool(null)
    } catch (e) {
      setError(errorText(e))
    }
    refresh()
  }

  const tools = status?.tools.filter((t) => t.kind !== 'umu') ?? []
  const ownManaged = tools.some((t) => t.managed)
  const needsDxvk = mac && (status?.dxvk === false || status?.d9vk === false) && tools.some((t) => t.kind !== 'crossover')

  return (
    <Section
      title={mac ? 'Wine Staging & DXVK' : 'Proton'}
      hint={
        mac
          ? 'Windows games run on macOS through Wine Staging + DXVK (Metal), CrossOver, Whisky, or Game Porting Toolkit. Kryoto can get a ready-to-use runtime for you.'
          : 'Proton runs Windows games on Linux. Kryoto gets it for you, like Steam does.'
      }
    >
        <div className="grid gap-3">
          {tools.length ? (
            <ul className="kryo-radius grid gap-px overflow-hidden border border-border bg-border">
              {tools.map((t) => (
                <li key={t.path} className="flex items-center gap-3 bg-card px-3 py-2.5">
                  <span className="grid min-w-0 grow">
                    <b className="truncate text-xs text-foreground">{t.name}</b>
                    <span className="truncate text-[10px] text-muted-foreground">{toolSubtitle(t)}</span>
                  </span>
                  {t.managed ? (
                    <Button size="sm" variant="ghost" onClick={() => remove(t)} disabled={!!busy}>
                      <Trash2 className="size-3" />
                      Remove
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : status ? (
            <Caption>{mac ? 'No Wine, CrossOver, Whisky or Game Porting Toolkit found yet.' : 'No Proton or Wine on this computer yet.'}</Caption>
          ) : null}

          {busy ? (
            <div className="grid gap-1.5">
              <AsciiBar fraction={busy.fraction} cells={28} className="text-foreground" />
              <Caption>{busy.step}</Caption>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant={!ownManaged || needsDxvk ? 'primary' : 'outline'} onClick={() => install()}>
                {ownManaged && !needsDxvk ? <RefreshCw className="size-3" /> : <Download className="size-3" />}
                {mac ? (needsDxvk ? 'Get Wine + DXVK runtime' : ownManaged ? 'Get the newest runtime' : 'Get Wine + DXVK') : ownManaged ? 'Get the newest Proton' : 'Get Proton'}
              </Button>
              <Caption>{mac ? 'About 230 MB, once.' : 'About 500 MB, once.'}</Caption>
            </div>
          )}
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
          {mac && status?.rosetta === false ? (
            <p className="text-xs text-warning">
              Rosetta 2 is needed on Apple Silicon to run Windows games. Run <code className="kryo-ascii-art">softwareupdate --install-rosetta</code> in Terminal.
            </p>
          ) : null}
          {status ? (
            <Caption>
              {mac
                ? 'CrossOver, Whisky, Game Porting Toolkit, Heroic / Mythic runners and Homebrew Wine are detected automatically.'
                : status.umu
                  ? "Games run inside Steam's game runtime, the same way Steam runs them."
                  : "Get Proton also sets up Steam's game runtime, so games run the way Steam runs them."}
            </Caption>
          ) : null}
        </div>
    </Section>
  )
}
