/** Icons not in lucide, drawn to its rules so they sit beside it: 24×24,
 *  `currentColor` throughout. Inlined because an `<img>` cannot inherit
 *  text colour. */

interface IconProps {
  className?: string
}

/** Opens the settings sheet (reicon `outline/setting-42`). Sliders rather
 *  than a hamburger: it opens preferences, not navigation. */
export function SettingsIcon({ className }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M22 6.5H16" />
      <path d="M6 6.5H2" />
      <path d="M10 10C11.933 10 13.5 8.433 13.5 6.5C13.5 4.567 11.933 3 10 3C8.067 3 6.5 4.567 6.5 6.5C6.5 8.433 8.067 10 10 10Z" />
      <path d="M22 17.5H18" />
      <path d="M8 17.5H2" />
      <path d="M14 21C15.933 21 17.5 19.433 17.5 17.5C17.5 15.567 15.933 14 14 14C12.067 14 10.5 15.567 10.5 17.5C10.5 19.433 12.067 21 14 21Z" />
    </svg>
  )
}

/** Official macOS / Apple silhouette mark. */
export function AppleIcon({ className }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M15.49 3.84c.84-1.01 1.4-2.42 1.25-3.84-1.21.05-2.67.8-3.54 1.82-.78.9-1.45 2.34-1.27 3.71 1.34.11 2.72-.68 3.56-1.69zm-3.34 3.06c-.95 0-2.42-1.08-3.96-1.04-2.04.03-3.91 1.18-4.96 3.01-2.12 3.68-.55 9.11 1.52 12.09 1.01 1.46 2.21 3.09 3.79 3.04 1.52-.06 2.09-.99 3.94-.99 1.83 0 2.35.99 3.96.95 1.64-.03 2.68-1.48 3.68-2.95 1.15-1.69 1.63-3.32 1.66-3.41-.04-.02-3.18-1.22-3.22-4.86-.03-3.04 2.48-4.49 2.6-4.56-1.43-2.09-3.63-2.32-4.39-2.38-2-.15-3.68 1.1-4.62 1.1z" />
    </svg>
  )
}

/** Crisp Windows 11 four-pane brand mark. */
export function WindowsIcon({ className }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="2.5" y="2.5" width="8.7" height="8.7" rx="0.7" />
      <rect x="12.8" y="2.5" width="8.7" height="8.7" rx="0.7" />
      <rect x="2.5" y="12.8" width="8.7" height="8.7" rx="0.7" />
      <rect x="12.8" y="12.8" width="8.7" height="8.7" rx="0.7" />
    </svg>
  )
}

/** Minimalist Tux penguin mark for Linux — clean silhouette that stays legible at 14px–24px. */
export function LinuxIcon({ className }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 1.75c-2.65 0-4.35 1.85-4.35 4.45 0 1.25.25 2.2.05 2.9-.3.95-1.45 2.3-2.25 3.75-.75 1.35-1.1 2.7-.85 3.85.22 1 .95 1.45 1.75 1.35.12.75.48 1.45 1.05 2.02-.58.32-1.2.72-1.35 1.22-.2.65.4 1.26 1.5 1.36 1.15.1 2.45-.12 3.15-.65.42.1.85.15 1.3.15s.88-.05 1.3-.15c.7.53 2 .75 3.15.65 1.1-.1 1.7-.71 1.5-1.36-.15-.5-.77-.9-1.35-1.22.57-.57.93-1.27 1.05-2.02.8.1 1.53-.35 1.75-1.35.25-1.15-.1-2.5-.85-3.85-.8-1.45-1.95-2.8-2.25-3.75-.2-.7.05-1.65.05-2.9 0-2.6-1.7-4.45-4.35-4.45zm-1.45 3.85a.75.75 0 1 1 0 1.5.75.75 0 0 1 0-1.5zm2.9 0a.75.75 0 1 1 0 1.5.75.75 0 0 1 0-1.5zm-1.45 2.15c1.1 0 1.95.48 1.95.95 0 .48-.85 1.05-1.95 1.05s-1.95-.57-1.95-1.05c0-.47.85-.95 1.95-.95zm0 3.2c1.85 0 3.25 1.9 3.25 4.45 0 2.05-1.15 3.55-3.25 3.55s-3.25-1.5-3.25-3.55c0-2.55 1.4-4.45 3.25-4.45z"
      />
    </svg>
  )
}
