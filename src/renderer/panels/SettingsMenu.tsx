import { useEffect, useRef, useState } from 'react'
import { useViewFinderStore } from '../state/store'
import { THEMES } from '../themes'
import { VersionBadge } from '../VersionBadge'

// Theme picker behind the gear button next to the search field.
export function SettingsMenu(): React.JSX.Element {
  const theme = useViewFinderStore((s) => s.theme)
  const setTheme = useViewFinderStore((s) => s.setTheme)

  // <details> only closes by tapping its own summary again - on a phone the
  // expected dismissal is tapping anywhere else (or Escape on desktop).
  const settingsRef = useRef<HTMLDetailsElement>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  useEffect(() => {
    if (!settingsOpen) return
    const close = (): void => {
      if (settingsRef.current) settingsRef.current.open = false
    }
    const onPointerDown = (e: PointerEvent): void => {
      if (!settingsRef.current?.contains(e.target as Node)) close()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [settingsOpen])

  return (
    <details className="settings" ref={settingsRef} onToggle={(e) => setSettingsOpen(e.currentTarget.open)}>
      <summary className="settings__toggle" aria-label="Settings" title="Settings">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="2" />
          <path
            d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </svg>
      </summary>
      <fieldset className="settings__panel">
        <legend className="settings__legend">Style</legend>
        {THEMES.map((t) => (
          <label key={t.id} className="settings__option">
            <input
              type="radio"
              name="vf-theme"
              value={t.id}
              checked={theme === t.id}
              onChange={() => setTheme(t.id)}
            />
            <span className="settings__option-text">
              <span className="settings__option-name">{t.label}</span>
              <span className="settings__option-desc">{t.description}</span>
            </span>
          </label>
        ))}
        <VersionBadge />
      </fieldset>
    </details>
  )
}
