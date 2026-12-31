import { useMessages } from '../lib/i18n'
import { PALETTES, setPalette, usePalette, type Palette } from '../lib/theme'
import { Labelled, Segmented } from './Segmented'

const SWATCH: Record<Palette, string> = {
  mono: '#efefef',
  lime: '#c8f24f',
  blue: '#5b9cff',
}

export function PalettePicker({ className, compact }: { className?: string; compact?: boolean }) {
  const m = useMessages()
  const current = usePalette()
  return (
    <Labelled label={m.theme.palette} className={className} compact={compact}>
      <Segmented
        label={m.theme.palette}
        value={current}
        onChange={setPalette}
        options={PALETTES.map((option) => ({
          value: option,
          content: (
            <>
              <span
                aria-hidden
                className="size-2.5 rounded-full ring-1 ring-fg/[0.18]"
                style={{ background: SWATCH[option] }}
              />
              {m.theme.palettes[option]}
            </>
          ),
        }))}
      />
    </Labelled>
  )
}
