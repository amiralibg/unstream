/** Shared motion language across Unstream.
 *
 *  Springs carry velocity when interrupted (rapid skips, sheet drags, tab
 *  switches); curves handle crisp deterministic UI responses. */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const
export const EASE_IN_OUT = [0.77, 0, 0.175, 1] as const
export const EASE_DRAWER = [0.32, 0.72, 0, 1] as const

export const SPRING_SNAPPY = {
  type: 'spring' as const,
  stiffness: 480,
  damping: 36,
  mass: 0.85,
}

export const SPRING_SHEET = {
  type: 'spring' as const,
  duration: 0.42,
  bounce: 0.14,
}

export const SPRING_GENTLE = {
  type: 'spring' as const,
  duration: 0.55,
  bounce: 0.1,
}
