import { useLayoutEffect, useRef } from 'react'
import { useViewFinderStore } from '../state/store'
import { DirectionsView } from './DirectionsView'
import { SearchBar } from './SearchBar'
import { SavedLocations } from './SavedLocations'
import { SettingsMenu } from './SettingsMenu'
import { SidebarFilters } from './SidebarFilters'
import { SidebarResults } from './SidebarResults'
import { useSheetDrag } from './useSheetDrag'
import { ChevronRightIcon, CloseIcon } from '../icons'
import { Logo } from '../Logo'

// Single unified left panel - the app's one persistent floating card,
// replacing what used to be a separate brand card, spot list, and status
// toast scattered around the screen.
export function Sidebar(): React.JSX.Element {
  const status = useViewFinderStore((s) => s.viewpointsStatus)
  const sidebarOpen = useViewFinderStore((s) => s.sidebarOpen)
  const toggleSidebar = useViewFinderStore((s) => s.toggleSidebar)
  const setSidebarOpen = useViewFinderStore((s) => s.setSidebarOpen)
  const routeDestination = useViewFinderStore((s) => s.routeDestination)
  const clearRoute = useViewFinderStore((s) => s.clearRoute)

  // On phone portrait the sheet IS the collapsed bar - it just sits pushed
  // down to its peek height (see .sidebar--hidden in global.css) - so one
  // element and one drag hook cover both states. The separate corner
  // button is desktop/landscape only (hidden on phone portrait in CSS)
  // and needs no drag at all: it's a plain click target there.
  const sheetRef = useRef<HTMLElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const { zoneHandlers, scrollHandlers } = useSheetDrag(sheetRef, scrollRef, sidebarOpen, setSidebarOpen)

  // The collapsed sheet should peek exactly far enough to show everything
  // down to the bottom of the search field. Measuring that (rather than
  // hard-coding a height) keeps it correct across font scaling, a wrapped
  // title, and locale-driven text length - any of which would otherwise
  // clip the search box or leave dead space under it. --vf-sheet-peek's
  // value in global.css is only the pre-measurement fallback.
  useLayoutEffect(() => {
    const sheet = sheetRef.current
    if (!sheet) return

    const measure = (): void => {
      const search = sheet.querySelector('.search-bar')
      if (!search) return
      // Measured while open (the sheet's natural, un-shrunk layout), so
      // this is just "how far down the search field's bottom edge sits" -
      // the same number collapsed height needs to target.
      // The installed iPhone app collapses to a fixed-height capsule instead
      // (see global.css's vf-device-corners rules) - nothing to measure.
      if (document.documentElement.classList.contains('vf-device-corners')) return
      const peek = search.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top
      if (peek > 0) sheet.style.setProperty('--vf-sheet-peek', `${Math.round(peek)}px`)
    }

    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])

  return (
    <>
      {/* Desktop and landscape only - phone portrait hides this entirely
          (see global.css) because there the sheet itself stays on screen,
          peeking, instead of being replaced by a separate control. */}
      <button
        type="button"
        className={`sidebar-reopen vf-card${status === 'loading' ? ' sidebar-reopen--loading' : ''}${sidebarOpen ? ' sidebar-reopen--hidden' : ''}`}
        onClick={() => setSidebarOpen(true)}
        aria-label={status === 'loading' ? 'Show sidebar (loading viewpoints)' : 'Show sidebar'}
      >
        <span className="sidebar-reopen__arrow" aria-hidden="true">
          <ChevronRightIcon size={16} />
        </span>
      </button>
      {/* Phone-portrait drag surface (hidden elsewhere, see global.css):
          drags the whole sheet between peeking and open via sheetRef.
          zoneHandlers live on the whole <aside> (not just the grabber
          row below) so any non-interactive spot on the collapsed card,
          or the grabber/header while open, works - not just a thin
          handle strip. The scrollable body below has its own separate
          scrollHandlers (see .sidebar__scroll) for pull-down-past-the-
          top-of-the-list overscroll-to-close, the way Apple/Google
          Maps' own sheet works. The explicit collapse button in the
          header still covers desktop/non-touch use. */}
      <aside
        ref={sheetRef}
        className={`vf-card sidebar${sidebarOpen ? '' : ' sidebar--hidden'}`}
        {...zoneHandlers}
      >
      <div
        className="sidebar__grabber"
        role="button"
        tabIndex={0}
        aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') toggleSidebar()
        }}
      >
        <span className="sidebar__handle" aria-hidden="true" />
      </div>

      {/* Just the mark, small and quiet in the corner - "View Finder" (the
          h1 + subtitle this replaces) is what the mark itself already
          says, and dropping the text row means the search field below
          sits noticeably higher instead of under a full title block. The
          app's actual name/description still exist for anyone who needs
          them literally: the <title> tag and the mark's alt text below. */}
      {routeDestination ? (
        <header className="sidebar__header sidebar__header--directions" title={`Directions to ${routeDestination.name || 'destination'}`}>
          <div className="sidebar__directions-title">
            {routeDestination.name || 'Directions'}
          </div>
          <button type="button" className="sidebar__cancel-route" onClick={clearRoute} aria-label="Cancel directions">
            <CloseIcon size={16} />
          </button>
        </header>
      ) : (
        <header className="sidebar__header" title="View Finder: scenic high ground, reachable by car">
          <span className="sidebar__brand">
            <Logo />
            <span className="sidebar__wordmark">View Finder</span>
          </span>
          <span className="sidebar__tagline">High ground you can drive to</span>
        </header>
      )}

      {/* The search field is inside the strip that stays visible while the
          sheet is collapsed, so it can be tapped without opening the sheet
          first - but its results dropdown would render below the fold. Any
          focus landing in here opens the sheet so the results have
          somewhere to go. */}
      {!routeDestination && (
        <div
          onFocus={() => {
            if (!sidebarOpen) setSidebarOpen(true)
          }}
        >
          <SearchBar>
            <SettingsMenu />
          </SearchBar>
        </div>
      )}

      {routeDestination ? (
        <div className="sidebar__body">
          <DirectionsView />
        </div>
      ) : (
        // One scroll region for filters + results together (not just the
        // list on its own) - filters scroll away with everything else
        // instead of permanently eating space above a cramped, separately-
        // scrolling list, which is what made the list hard to see/browse
        // on the shorter mobile sheet. Also the overscroll-to-close
        // surface on phone portrait - see scrollHandlers/useSheetDrag.
        <div className="sidebar__scroll" ref={scrollRef} {...scrollHandlers}>
          <SavedLocations />
          <SidebarFilters />
          <SidebarResults />

        </div>
      )}

      <footer className="sidebar__footer">
        <a href="https://github.com/S1xinch/View-Finder" target="_blank" rel="noopener noreferrer">
          GitHub
        </a>
        <span aria-hidden="true">·</span>
        <a href="https://github.com/S1xinch/View-Finder/releases/latest" target="_blank" rel="noopener noreferrer">
          Download desktop app
        </a>
        <span aria-hidden="true">·</span>
        <a href="https://github.com/S1xinch/View-Finder#troubleshooting" target="_blank" rel="noopener noreferrer">
          Troubleshooting
        </a>
        <span aria-hidden="true">·</span>
        <a href="https://s1xinch.github.io/View-Finder/privacy.html" target="_blank" rel="noopener noreferrer">
          Privacy
        </a>
        <span aria-hidden="true">·</span>
        <a href="https://s1xinch.github.io/View-Finder/terms.html" target="_blank" rel="noopener noreferrer">
          Terms
        </a>
      </footer>
      </aside>
    </>
  )
}
