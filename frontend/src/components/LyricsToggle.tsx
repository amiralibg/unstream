import { Captions, CaptionsOff } from 'lucide-react'
import { useDownloadSettings } from '../lib/downloads'
import { useMessages } from '../lib/i18n'
import { Labelled, Segmented } from './Segmented'

export function LyricsToggle({ className }: { className?: string }) {
  const { embedLyrics, setEmbedLyrics } = useDownloadSettings()
  const m = useMessages()
  return (
    <Labelled label={m.lyrics.embed.label} className={className}>
      <Segmented
        label={m.lyrics.embed.action}
        value={embedLyrics ? 'on' : 'off'}
        onChange={(next) => setEmbedLyrics(next === 'on')}
        options={[
          { value: 'on', label: m.lyrics.embed.on, content: <Captions className="size-3.5" /> },
          {
            value: 'off',
            label: m.lyrics.embed.off,
            content: <CaptionsOff className="size-3.5" />,
          },
        ]}
      />
    </Labelled>
  )
}
