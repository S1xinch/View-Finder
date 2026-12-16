import { useEffect, useMemo, useState } from 'react'
import { useViewFinderStore, useWithAccessReports } from '../state/store'
import { SpotRow } from './SpotRow'
import type { Viewpoint } from '@shared/ipcContract'

// Most fetches (especially cache hits, common while re-panning over
// recently-viewed areas) resolve faster than this - showing a loading
// message for those just adds visual noise/flicker rather than useful
// feedback. Only reveal it if a fetch is still running after a brief delay.
const LOADING_REVEAL_DELAY_MS = 250

function passesFilters(
  vp: Viewpoint,
  minElevationMeters: number,
  maxDistanceToRoadMeters: number,
  showOsmViewpoints: boolean,
  showComputedPeaks: boolean
): boolean {
  const isComputed = vp.category === 'computed_peak'
  if (isComputed && !showComputedPeaks) return false
  if (!isComputed && !showOsmViewpoints) return false
  if ((vp.elevationMeters ?? 0) < minElevationMeters) return false
  const distance = vp.distanceToRoadMeters
  // Unknown distance (no road data) is never excluded here - matches the
  // permissive treatment already applied server-side in
  // roadReachability.ts, for the same reason: missing data isn't evidence
  // of unreachability.
  if (distance != null && distance > maxDistanceToRoadMeters) return false
  return true
}

// Threshold for the "zoom in for a clearer view" hint - past this many
// pins on screen at once, individual markers start overlapping/clustering
// visually rather than being individually useful.
const MANY_RESULTS_THRESHOLD = 40

// Tile count above which a failed search was covering enough ground that
// "try a smaller area" is genuinely good advice, not just noise - matches
// what a typical viewport already produces well before MIN_ZOOM_FOR_VIEWPOINTS
// (see useViewpoints.ts), so this only fires for real "too much at once" cases.
const MANY_TILES_THRESHOLD = 4

// Maps the raw error text (network error codes, HTTP statuses, etc.) to a
// plain-language explanation. The exact original message is kept as the
// element's `title` (a hover tooltip) so it's not lost for troubleshooting.
// tilesTotal (the failed request's own tile count, if known - see the
// store's setViewpointsError comment for why progress survives into the
// error state) lets a timeout specifically suggest zooming in: a request
// covering many tiles is both more likely to time out and has an easy fix
// the generic "try again" advice doesn't mention.
function friendlyMessage(error: string, tilesTotal: number | null): string {
  const searchedManyTiles = tilesTotal != null && tilesTotal >= MANY_TILES_THRESHOLD
  if (/timeout|timed out/i.test(error)) {
    return searchedManyTiles
      ? "That search covered a lot of ground and timed out — try zooming in to search a smaller area."
      : "The search timed out — try again in a moment."
  }
  if (/ERR_CONNECTION|ConnectTimeout|ETIMEDOUT|ENOTFOUND|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED/i.test(error)) {
    return "Couldn't reach OpenStreetMap's servers — check your internet connection and try again."
  }
  if (/\b429\b/.test(error)) {
    return "OpenStreetMap's free server is asking us to slow down — try again in a moment."
  }
  if (/\b50[234]\b/.test(error)) {
    return "OpenStreetMap's free server is temporarily unavailable — try again in a moment."
  }
  return searchedManyTiles
    ? "Couldn't load viewpoints — try zooming in to search a smaller area, or try again in a moment."
    : "Couldn't load viewpoints — try again in a moment."
}

// Search status (loading, error, empty) and the filtered spot list.
export function SidebarResults(): React.JSX.Element {
  const viewpoints = useWithAccessReports(useViewFinderStore((s) => s.viewpoints))
  const status = useViewFinderStore((s) => s.viewpointsStatus)
  const error = useViewFinderStore((s) => s.viewpointsError)
  const progress = useViewFinderStore((s) => s.viewpointsProgress)
  const filters = useViewFinderStore((s) => s.filters)
  const showPrivateLand = useViewFinderStore((s) => s.showPrivateLand)
  const showOsmViewpoints = useViewFinderStore((s) => s.showOsmViewpoints)
  const showComputedPeaks = useViewFinderStore((s) => s.showComputedPeaks)
  const requestViewpointsRefresh = useViewFinderStore((s) => s.requestViewpointsRefresh)
  const photographerMode = useViewFinderStore((s) => s.photographerMode)
  const shotTarget = useViewFinderStore((s) => s.shotTarget)
  const setShotTarget = useViewFinderStore((s) => s.setShotTarget)
  // A fresh object re-runs useShots for the same landmark.
  const retry = photographerMode && shotTarget ? () => setShotTarget({ ...shotTarget }) : requestViewpointsRefresh

  const [showLoading, setShowLoading] = useState(false)

  useEffect(() => {
    if (status !== 'loading') {
      setShowLoading(false)
      return
    }
    const timer = setTimeout(() => setShowLoading(true), LOADING_REVEAL_DELAY_MS)
    return () => clearTimeout(timer)
  }, [status])

  const filtered = useMemo(
    () =>
      viewpoints.filter((vp) =>
        // Min elevation is a high-ground filter; photo spots ignore it.
        passesFilters(
          vp,
          photographerMode ? 0 : filters.minElevationMeters,
          filters.maxDistanceToRoadMeters,
          showOsmViewpoints,
          showComputedPeaks
        )
      ),
    [viewpoints, filters, showOsmViewpoints, showComputedPeaks, photographerMode]
  )
  // On private land or behind a locked gate - listed separately, and only
  // while the Private land toggle is on.
  const open = useMemo(() => filtered.filter((vp) => !vp.restricted), [filtered])
  const restricted = useMemo(() => filtered.filter((vp) => vp.restricted), [filtered])

  // Raw (pre-filter) counts by category, for the empty/ready-state
  // breakdowns below - lets a message say *which* category came up short
  // instead of just "nothing found", including revealing when computed
  // peaks are 0 because they were never searched (see coolSpotOrchestrator's
  // lazy-elevation skip) rather than because none exist.
  const osmCount = useMemo(() => viewpoints.filter((vp) => vp.category !== 'computed_peak').length, [viewpoints])
  const computedCount = viewpoints.length - osmCount

  return (
    <div className="sidebar__body">
      {status === 'zoomed-out' && <div className="sidebar__status">Zoom in to see viewpoints and peaks</div>}

      {status === 'idle' && (
        <div className="sidebar__status">
          {photographerMode ? 'Tap a landmark badge on the map, then Find photo spots' : 'Pan the map to find scenic spots'}
        </div>
      )}

      {status === 'loading' && showLoading && (
        <div className="sidebar__status sidebar__status--loading">
          {progress
            ? `Searching${progress.tilesTotal > 1 ? ` (${progress.tilesCompleted}/${progress.tilesTotal} areas)` : ''}${
                progress.viewpointsFound > 0 ? ` — found ${progress.viewpointsFound} so far` : ''
              }…`
            : photographerMode && shotTarget
              ? `Finding photo spots for ${shotTarget.name}…`
              : 'Loading viewpoints…'}
          {/* A determinate fill only makes sense once there's more
              than one tile to actually track progress across - a
              single-tile fetch (the common case) falls back to the
              original indeterminate animation instead of a bar
              that's just either 0% or 100%. */}
          {progress && progress.tilesTotal > 1 ? (
            <div
              className="sidebar__status-progress sidebar__status-progress--determinate"
              style={{ width: `${Math.round((progress.tilesCompleted / progress.tilesTotal) * 100)}%` }}
            />
          ) : (
            <div className="sidebar__status-progress" />
          )}
        </div>
      )}
      {status === 'loading' && showLoading && (
        <div aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div className="sidebar__skeleton" key={i}>
              <span className="sidebar__skeleton-badge" />
              <span className="sidebar__skeleton-lines">
                <span />
                <span />
              </span>
            </div>
          ))}
        </div>
      )}

      {status === 'error' && (
        <div className="sidebar__status sidebar__status--error" title={error ?? undefined}>
          {photographerMode
            ? `Couldn't find photo spots: ${error ?? 'unknown error'}`
            : friendlyMessage(error ?? '', progress?.tilesTotal ?? null)}
          <button type="button" className="sidebar__retry" onClick={retry}>
            Try again
          </button>
        </div>
      )}

      {status === 'ready' && photographerMode && shotTarget && (
        <>
          <div className="sidebar__count">
            {open.length} photo spot{open.length === 1 ? '' : 's'}
            <span className="sidebar__count-meta">for {shotTarget.name}</span>
          </div>
          <div className="sidebar__rows">
            {open.length === 0 && (
              <div className="sidebar__empty">
                No spot near a road has a clear view of {shotTarget.name} with enough detail for your camera. A longer lens or another landmark may work.
              </div>
            )}
            {open.map((vp) => (
              <SpotRow key={vp.id} spot={vp} />
            ))}
          </div>
        </>
      )}

      {status === 'ready' && !photographerMode && (
        <>
          <div className="sidebar__count">
            {open.length} spot{open.length === 1 ? '' : 's'}
            {viewpoints.length > 0 && (
              <span className="sidebar__count-meta">
                {osmCount} mapped · {computedCount} estimated
                {restricted.length > 0 && ` · ${restricted.length} private`}
                {open.length > MANY_RESULTS_THRESHOLD && ' · zoom in to narrow down'}
              </span>
            )}
          </div>
          <div className="sidebar__rows">
            {viewpoints.length === 0 && (
              <div className="sidebar__empty">No scenic spots found here — try zooming out to search a wider area</div>
            )}
            {viewpoints.length > 0 && filtered.length === 0 && (
              <div className="sidebar__empty">
                No spots match these filters — found {osmCount} tagged viewpoint{osmCount === 1 ? '' : 's'} and{' '}
                {computedCount} computed peak{computedCount === 1 ? '' : 's'} here, all filtered out
              </div>
            )}
            {open.length === 0 && restricted.length > 0 && (
              <div className="sidebar__empty">
                {restricted.length === 1 ? 'The only spot' : `All ${restricted.length} spots`} here{' '}
                {restricted.length === 1 ? 'is' : 'are'} on private land or behind a locked gate
                {!showPrivateLand && ' — turn on Private land to see them'}
              </div>
            )}
            {open.map((vp) => (
              <SpotRow key={vp.id} spot={vp} />
            ))}
          </div>
          {showPrivateLand && restricted.length > 0 && (
            <section aria-label="Private access spots">
              <div className="sidebar__count">Private access</div>
              <div className="sidebar__rows">
                {restricted.map((vp) => (
                  <SpotRow key={vp.id} spot={vp} />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}
