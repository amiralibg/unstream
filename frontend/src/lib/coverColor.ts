import { useEffect, useState } from 'react'

export interface AmbientColors {
  primary: string
  secondary: string
}

const cache = new Map<string, AmbientColors | null>()

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  return [Math.round(h * 60), Math.round(s * 100), Math.round(l * 100)]
}

/** Extract two restrained, dark-mode-safe ambient tones from album artwork.
 *  Clamps saturation and lightness so every album feels bespoke without ever
 *  turning the black canvas muddy or neon. */
function sampleImage(img: HTMLImageElement): AmbientColors | null {
  const size = 16
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(img, 0, 0, size, size)
  let data: Uint8ClampedArray
  try {
    data = ctx.getImageData(0, 0, size, size).data
  } catch {
    // Tainted canvas (remote host without CORS headers).
    return null
  }

  let bestScore = -1
  let bestHsl: [number, number, number] = [0, 0, 22]
  let secondScore = -1
  let secondHsl: [number, number, number] = [0, 0, 16]

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 200) continue
    const hsl = rgbToHsl(data[i], data[i + 1], data[i + 2])
    const [, s, l] = hsl
    if (l < 8 || l > 90) continue
    // Prefer rich mid-tone colors over washed-out grays or near-black shadows.
    const lWeight = 1 - Math.abs(l - 48) / 48
    const score = (s / 100) * 0.72 + lWeight * 0.28
    if (score > bestScore) {
      bestScore = score
      bestHsl = hsl
    } else if (score > secondScore && Math.abs(hsl[0] - bestHsl[0]) > 28) {
      secondScore = score
      secondHsl = hsl
    }
  }

  if (bestScore < 0) return null
  const pS = Math.min(58, Math.max(18, bestHsl[1]))
  const pL = Math.min(44, Math.max(24, bestHsl[2]))
  const sH = secondScore > 0 ? secondHsl[0] : (bestHsl[0] + 34) % 360
  const sS = Math.min(48, Math.max(14, secondScore > 0 ? secondHsl[1] : pS - 10))
  const sL = Math.min(34, Math.max(18, secondScore > 0 ? secondHsl[2] : pL - 8))

  return {
    primary: `hsl(${bestHsl[0]} ${pS}% ${pL}%)`,
    secondary: `hsl(${sH} ${sS}% ${sL}%)`,
  }
}

/** Deterministic fallback tone when artwork has no CORS headers, so remote
 *  Deezer/iTunes covers still get a subtle, consistent atmospheric tint. */
function hashFallback(key: string): AmbientColors {
  let h = 2166136261
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  const hue = Math.abs(h) % 360
  return {
    primary: `hsl(${hue} 30% 30%)`,
    secondary: `hsl(${(hue + 38) % 360} 24% 22%)`,
  }
}

export function useCoverColor(
  coverUrl?: string | null,
  fallbackKey?: string,
): AmbientColors | null {
  const [colors, setColors] = useState<AmbientColors | null>(() => {
    if (!coverUrl) return fallbackKey ? hashFallback(fallbackKey) : null
    return cache.get(coverUrl) ?? (fallbackKey ? hashFallback(fallbackKey) : null)
  })

  useEffect(() => {
    if (!coverUrl) {
      setColors(fallbackKey ? hashFallback(fallbackKey) : null)
      return
    }
    if (cache.has(coverUrl)) {
      const cached = cache.get(coverUrl) ?? null
      setColors(cached ?? (fallbackKey ? hashFallback(fallbackKey) : null))
      return
    }
    let cancelled = false
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.decoding = 'async'
    img.onload = () => {
      if (cancelled) return
      const sampled = sampleImage(img)
      cache.set(coverUrl, sampled)
      setColors(sampled ?? (fallbackKey ? hashFallback(fallbackKey) : null))
    }
    img.onerror = () => {
      if (cancelled) return
      cache.set(coverUrl, null)
      setColors(fallbackKey ? hashFallback(fallbackKey) : null)
    }
    img.src = coverUrl
    return () => {
      cancelled = true
    }
  }, [coverUrl, fallbackKey])

  return colors
}
