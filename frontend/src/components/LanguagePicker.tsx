import { LOCALES, useLocale, useMessages } from '../lib/i18n'
import { Labelled, Segmented } from './Segmented'

export function LanguagePicker({ className, compact }: { className?: string; compact?: boolean }) {
  const { locale, setLocale } = useLocale()
  const m = useMessages()
  return (
    <Labelled label={m.language.label} className={className} compact={compact}>
      <Segmented
        label={m.language.picker}
        value={locale}
        onChange={setLocale}
        options={LOCALES.map((option) => ({
          value: option.code,
          content: option.short,
          label: option.label,
          lang: option.code,
        }))}
      />
    </Labelled>
  )
}
