import { Monitor, Moon, Sun } from 'lucide-react'
import { useMessages } from '../lib/i18n'
import { setThemePreference, THEME_PREFERENCES, useThemePreference } from '../lib/theme'
import { Labelled, Segmented } from './Segmented'

const ICONS = { system: Monitor, light: Sun, dark: Moon }

export function ThemePicker({ className, compact }: { className?: string; compact?: boolean }) {
  const m = useMessages()
  const current = useThemePreference()
  return (
    <Labelled label={m.theme.label} className={className} compact={compact}>
      <Segmented
        label={m.theme.label}
        value={current}
        onChange={setThemePreference}
        options={THEME_PREFERENCES.map((option) => {
          const Icon = ICONS[option]
          return { value: option, label: m.theme[option], content: <Icon className="size-3.5" /> }
        })}
      />
    </Labelled>
  )
}
