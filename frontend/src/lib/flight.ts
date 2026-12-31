/** The cover of a song someone just picked, travelling from the row they
 *  picked it in to the player that is now playing it. It says where the song
 *  went, once, and only for a click: a queue moving on by itself has no row
 *  under the pointer to leave from. */

let clickedAt = 0
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => (clickedAt = performance.now()), {
    capture: true,
    passive: true,
  })
}

const onScreen = (rect: DOMRect) =>
  rect.width > 0 && rect.bottom > 0 && rect.top < window.innerHeight

export function flyCover(id: string, target: HTMLElement | null): void {
  if (!target || performance.now() - clickedAt > 700) return
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const from = [...document.querySelectorAll<HTMLElement>(`[data-flight="${CSS.escape(id)}"]`)]
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .find(({ el, rect }) => !target.contains(el) && onScreen(rect))
  const picture = from?.el.querySelector('img') ?? (from?.el as HTMLImageElement | undefined)
  if (!from || !picture?.src) return

  const to = target.getBoundingClientRect()
  const cover = document.createElement('img')
  cover.src = picture.src
  cover.alt = ''
  cover.setAttribute('aria-hidden', 'true')
  Object.assign(cover.style, {
    position: 'fixed',
    left: `${to.left}px`,
    top: `${to.top}px`,
    width: `${to.width}px`,
    height: `${to.height}px`,
    objectFit: 'cover',
    zIndex: '60',
    pointerEvents: 'none',
    transformOrigin: 'top left',
    boxShadow: '0 12px 30px rgb(0 0 0 / 0.35)',
  })
  document.body.append(cover)

  const scale = from.rect.width / to.width
  const flight = cover.animate(
    [
      {
        transform: `translate(${from.rect.left - to.left}px, ${from.rect.top - to.top}px) scale(${scale})`,
        borderRadius: `${8 / scale}px`,
      },
      { transform: 'none', borderRadius: '50%' },
    ],
    { duration: 460, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
  )
  target.animate([{ opacity: 0 }, { opacity: 0, offset: 0.92 }, { opacity: 1 }], {
    duration: 460,
  })
  const land = () => cover.remove()
  flight.addEventListener('finish', land)
  flight.addEventListener('cancel', land)
}
