import { QUALITIES, qualityLabel } from '../lib/api'
import { useDownloadSettings } from '../lib/downloads'
import { useMessages } from '../lib/i18n'
import { Labelled, Segmented } from './Segmented'

export function QualityPicker({ className }: { className?: string }) {
  const { quality, setQuality } = useDownloadSettings()
  const m = useMessages()
  return (
    <Labelled label={m.quality.label} className={className}>
      <Segmented
        label={m.quality.group}
        value={quality}
        onChange={setQuality}
        options={QUALITIES.map((option) => ({
          value: option,
          content: qualityLabel(option, m),
          title: m.quality.hints[option],
        }))}
      />
    </Labelled>
  )
}
