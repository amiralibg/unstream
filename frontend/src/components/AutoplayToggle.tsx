import { useMessages } from '../lib/i18n'
import { usePlayer } from '../lib/player'
import { Labelled, Segmented } from './Segmented'

/** Whether the player keeps going with similar songs once the queue ends. */
export function AutoplayToggle({
  className,
  hideLabel = false,
}: {
  className?: string
  /** Where a heading beside it already says what it is. */
  hideLabel?: boolean
}) {
  const m = useMessages()
  const { autoplay, toggleAutoplay } = usePlayer()
  return (
    <Labelled label={m.player.autoplay.label} className={className} compact={hideLabel}>
      <Segmented
        label={m.player.autoplay.label}
        value={autoplay ? 'on' : 'off'}
        onChange={(next) => {
          if ((next === 'on') !== autoplay) toggleAutoplay()
        }}
        options={[
          { value: 'on', content: m.player.autoplay.onShort, title: m.player.autoplay.on },
          { value: 'off', content: m.player.autoplay.offShort, title: m.player.autoplay.off },
        ]}
      />
    </Labelled>
  )
}
