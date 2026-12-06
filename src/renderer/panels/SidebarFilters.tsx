import { useViewFinderStore } from '../state/store'
import { OfflineSave } from './OfflineSave'
import { saveTilesOffline, tilesForBounds, viewBounds } from '../utils/offlineArea'

// Shared by the "Search this area" button (spins while a fetch is running)
// and reused as-is for the "Try again" affordance on error - one glyph for
// every manual-refresh action in the sidebar.
function RefreshIcon({ spinning }: { spinning: boolean }): React.JSX.Element {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={spinning ? 'sidebar__refresh-icon sidebar__refresh-icon--spinning' : 'sidebar__refresh-icon'}
    >
      <path d="M20 12a8 8 0 1 1-2.34-5.66" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M20 4v5h-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

// Filter sliders, category chips, and the manual search/offline-save actions
// at the top of the sidebar's scroll region.
export function SidebarFilters(): React.JSX.Element {
  const map = useViewFinderStore((s) => s.map)
  const status = useViewFinderStore((s) => s.viewpointsStatus)
  const filters = useViewFinderStore((s) => s.filters)
  const setMinElevationMeters = useViewFinderStore((s) => s.setMinElevationMeters)
  const setMaxDistanceToRoadMeters = useViewFinderStore((s) => s.setMaxDistanceToRoadMeters)
  const showPrivateLand = useViewFinderStore((s) => s.showPrivateLand)
  const togglePrivateLand = useViewFinderStore((s) => s.togglePrivateLand)
  const showOsmViewpoints = useViewFinderStore((s) => s.showOsmViewpoints)
  const toggleShowOsmViewpoints = useViewFinderStore((s) => s.toggleShowOsmViewpoints)
  const showComputedPeaks = useViewFinderStore((s) => s.showComputedPeaks)
  const toggleShowComputedPeaks = useViewFinderStore((s) => s.toggleShowComputedPeaks)
  const requestViewpointsRefresh = useViewFinderStore((s) => s.requestViewpointsRefresh)

  return (
    <div className="sidebar__filters">
      <div className="sidebar__section-label">Filters</div>
      <label className="sidebar__filter">
        <span className="sidebar__filter-label">
          Min elevation <span className="sidebar__filter-value">{filters.minElevationMeters} m</span>
        </span>
        <input
          type="range"
          min={0}
          max={4000}
          step={50}
          value={filters.minElevationMeters}
          onChange={(e) => setMinElevationMeters(Number(e.target.value))}
        />
      </label>
      <label className="sidebar__filter">
        <span className="sidebar__filter-label">
          Max distance to road <span className="sidebar__filter-value">{filters.maxDistanceToRoadMeters} m</span>
        </span>
        <input
          type="range"
          min={0}
          max={500}
          step={25}
          value={filters.maxDistanceToRoadMeters}
          onChange={(e) => setMaxDistanceToRoadMeters(Number(e.target.value))}
        />
      </label>
      <div className="sidebar__section-label">Show on map</div>
      <div className="sidebar__chip-row">
        <label className="sidebar__checkbox">
          <input type="checkbox" checked={showOsmViewpoints} onChange={toggleShowOsmViewpoints} />
          <span>Mapped spots</span>
        </label>
        <label className="sidebar__checkbox">
          <input type="checkbox" checked={showComputedPeaks} onChange={toggleShowComputedPeaks} />
          <span>Estimated peaks</span>
        </label>
        <label className="sidebar__checkbox">
          <input type="checkbox" checked={showPrivateLand} onChange={togglePrivateLand} />
          <span>Private land</span>
        </label>
      </div>

      {/* Auto-search waits for panning to genuinely stop before
          firing (see DEBOUNCE_MS in useViewpoints.ts) - this lets
          the search happen immediately on demand instead, without
          waiting or needing to nudge the map. */}
      <button
        type="button"
        className="sidebar__search-button"
        onClick={requestViewpointsRefresh}
        disabled={status === 'loading'}
      >
        <RefreshIcon spinning={status === 'loading'} />
        Search this area
      </button>
      {map && (
        <OfflineSave
          label="Save this area for offline"
          save={(onProgress) => saveTilesOffline(map, tilesForBounds(viewBounds(map)), onProgress)}
        />
      )}
    </div>
  )
}
