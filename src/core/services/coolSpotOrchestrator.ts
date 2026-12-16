import type { BBox } from '../geo/types'
import { splitBBox, snapBBoxToGrid, isPointInBBox } from '../geo/tiling'
import { queryOverpass, type FetchLike } from '../osm/overpassClient'
import { buildViewpointQuery, parseViewpoints } from '../osm/viewpointQueries'
import { buildRoadQuery, parseGates, parseRoads } from '../osm/roadQueries'
import type { Gate, RoadSegment } from '../osm/roadQueries'
import { buildLandUseQuery, parseExcludedLandAreas } from '../osm/landUseQueries'
import { buildLandmarkQuery, parseLandmarks, type Landmark } from '../osm/landmarkQueries'
import type { ExcludedLandArea } from '../osm/landUseQueries'
import type { Viewpoint } from '../osm/types'
import { queryElevations } from '../elevation/elevationClient'
import { buildSampleGrid, findLocalMaxima, GRID_SIZE } from '../elevation/prominence'
import { pickZoomForBBox, sampleElevationsFromTiles, type TerrainTileLoader } from '../elevation/terrainTiles'
import type { PeakCandidate } from '../elevation/types'
import { mergeCandidates } from '../scoring/candidateBuilder'
import { markExcludedLand, markExcludedTenure, tenureCacheKey } from '../scoring/landUseFilter'
import { buildGatedCheck } from '../scoring/gateReachability'
import { queryTenureClass, type NswTenureClass } from '../landTenure/nswLandTenureClient'
import { scoreCandidates } from '../scoring/coolSpotScore'
import { distanceToNearestRoadMeters, isReachableByRoad } from '../scoring/roadReachability'
import {
  EYE_HEIGHT_M,
  bearingDeg,
  offsetPoint,
  scoreShot,
  shotDistanceRange,
  subjectRows,
  MIN_SUBJECT_ROWS,
  visibleFraction,
  type ShotCamera,
  type ShotSubject
} from '../scoring/shotFinder'
import type { CacheStore } from '../cache/CacheStore'

// OSM tags like tourism=viewpoint, road classes, and land-use boundaries
// all change slowly, so a long TTL keeps repeat pans cheap without the
// data going stale in any way a user would notice.
const OSM_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000

// Elevation is immutable - terrain doesn't change - so this is effectively
// "cache forever" within a single app session.
const ELEVATION_CACHE_TTL_MS = 365 * 24 * 60 * 60 * 1000

// Government land tenure classifications change far less often than OSM
// tags (a rezoning is a rare, deliberate event, not routine map editing),
// so this can safely outlive OSM_CACHE_TTL_MS.
const NSW_TENURE_CACHE_TTL_MS = 90 * 24 * 60 * 60 * 1000

function bboxKey(prefix: string, bbox: BBox): string {
  const round = (n: number): string => n.toFixed(3)
  return `${prefix}:${round(bbox.west)},${round(bbox.south)},${round(bbox.east)},${round(bbox.north)}`
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

export interface CoolSpotOrchestratorDeps {
  fetchImpl: FetchLike
  cache: CacheStore
  // Optional on-device elevation. When given, computed peaks are found by
  // reading terrain tiles on the device instead of calling Open-Meteo, and
  // the sample grid can be much denser (elevationGridSize, per side).
  // Open-Meteo stays the fallback if the tiles fail.
  terrainTileLoader?: TerrainTileLoader
  elevationGridSize?: number
}

// Reported as the OSM viewpoint tiles for the current request settle, one
// at a time - the UI's own progress indicator (see useViewpoints.ts) is the
// only consumer, so this is deliberately a plain callback rather than
// something the orchestrator persists anywhere. viewpointsFound is a
// running tally of each tile's own raw matches - it can overcount slightly
// versus the final returned list (tiles overlap at their shared edges, and
// getViewpoints still trims/dedupes/filters after every tile settles), so
// it's meant to read as "roughly this many so far", not a precise count.
export interface ViewpointsProgress {
  tilesCompleted: number
  tilesTotal: number
  viewpointsFound: number
}

export type ViewpointsProgressCallback = (progress: ViewpointsProgress) => void

interface RoadNetwork {
  roads: RoadSegment[]
  gates: Gate[]
}

export interface CoolSpotOrchestrator {
  getViewpoints: (bbox: BBox, onProgress?: ViewpointsProgressCallback) => Promise<Viewpoint[]>
  getExcludedLand: (bbox: BBox) => Promise<ExcludedLandArea[]>
  getGates: (bbox: BBox) => Promise<Gate[]>
  getLandmarks: (bbox: BBox) => Promise<Landmark[]>
  findShots: (subject: ShotSubject & { id: string; name: string }, camera: ShotCamera) => Promise<Viewpoint[]>
}

// The full "cool spots to drive to" pipeline: tiled Overpass viewpoint
// fetch + elevation-based computed peaks + roads + land-use exclusions,
// merged/filtered/scored into a ranked result. Platform-agnostic by
// design (no Electron/React/DOM imports, per core/'s own portability
// boundary) - takes its network and caching implementations as
// dependencies rather than owning them, so both the Electron main process
// (net.fetch + a disk-backed cache) and a plain browser build (fetch +
// an in-memory-only cache) can share this exact logic instead of
// duplicating it.
export function createCoolSpotOrchestrator(deps: CoolSpotOrchestratorDeps): CoolSpotOrchestrator {
  const { fetchImpl, cache, terrainTileLoader } = deps
  const tileGridSize = terrainTileLoader ? Math.max(GRID_SIZE, Math.round(deps.elevationGridSize ?? GRID_SIZE)) : GRID_SIZE

  // Only the most recently requested viewport's viewpoints are ever
  // actually wanted (the renderer already discards stale results
  // client-side). Without this, rapid panning piles up several concurrent
  // multi-tile Overpass queries that all keep running for viewports the
  // user has since left. Aborting the previous one as soon as a new one
  // starts fixes both. Scoped per-orchestrator-instance (a closure
  // variable, not a module-level one) so main and web each get their own
  // independent request lifecycle.
  let currentRequest: AbortController | null = null

  // getExcludedLandAreas has two independent callers that can legitimately
  // both want the exact same snapped bbox at nearly the same instant: the
  // "show private/farmland" overlay (getExcludedLand) and getViewpoints'
  // own internal land-use fetch (for exclusion-filtering candidates),
  // triggered off the same map moveend event by two separate hooks. With a
  // cold cache both would otherwise fire an identical Overpass query at
  // once - this tracks an in-flight fetch per cache key so the second
  // caller awaits the first's result instead of duplicating the request.
  // Deliberately not tied to either caller's AbortSignal - like a losing
  // endpoint race in overpassClient.ts, a caller that's since been
  // superseded just stops waiting on it, but the fetch itself keeps
  // running and still populates the cache for whoever asks next.
  const inFlightExcludedLand = new Map<string, Promise<ExcludedLandArea[]>>()
  const inFlightRoads = new Map<string, Promise<RoadNetwork>>()

  async function fetchTile(tile: BBox, label: string, signal: AbortSignal): Promise<Viewpoint[]> {
    const key = bboxKey('viewpoints', tile)
    const cached = await cache.get<Viewpoint[]>(key)
    if (cached) {
      console.log(`[coolSpotOrchestrator] ${label}: cache hit (${cached.length})`)
      return cached
    }

    console.log(`[coolSpotOrchestrator] ${label}: querying Overpass...`)
    const response = await queryOverpass(buildViewpointQuery(tile), { fetchImpl, signal })
    const viewpoints = parseViewpoints(response)
    console.log(
      `[coolSpotOrchestrator] ${label}: ${response.elements.length} raw element(s), ${viewpoints.length} matched viewpoint(s)`
    )
    await cache.set(key, viewpoints, OSM_CACHE_TTL_MS)
    return viewpoints
  }

  async function getOsmViewpoints(
    bbox: BBox,
    signal: AbortSignal,
    onProgress?: ViewpointsProgressCallback
  ): Promise<Viewpoint[]> {
    const tiles = splitBBox(bbox)

    console.log(
      `[coolSpotOrchestrator] getViewpoints bbox=(${bbox.west.toFixed(3)},${bbox.south.toFixed(3)},${bbox.east.toFixed(3)},${bbox.north.toFixed(3)}) -> ${tiles.length} tile(s)`
    )

    let tilesCompleted = 0
    let viewpointsFound = 0
    onProgress?.({ tilesCompleted, tilesTotal: tiles.length, viewpointsFound })

    // Tiles are fetched in parallel rather than one-at-a-time: a
    // sequential loop with a delay between tiles meant a 4-tile viewport
    // could take several seconds even when Overpass itself responds
    // quickly. A typical viewport only ever produces a handful of tiles
    // (the hard cap in tiling.ts, combined with the caller's zoom gate,
    // keeps this from ever becoming a real burst of concurrent requests).
    //
    // allSettled, not all: under real-world rate-limiting a single tile
    // out of several can fail (e.g. transient 429) while its neighbors
    // succeed just fine - Promise.all would throw away every already-
    // fetched, perfectly good tile just because one other tile hiccuped,
    // which is exactly the kind of wasted request this tiling exists to
    // avoid repeating.
    //
    // The .then/.catch here (rather than reading progress back out of the
    // allSettled results afterward) is what makes this actually
    // incremental - onProgress needs to fire as each tile settles, not
    // all at once after every tile is already done, which is the only
    // thing allSettled itself would allow.
    const results = await Promise.allSettled(
      tiles.map((tile, i) =>
        fetchTile(tile, `tile ${i + 1}/${tiles.length}`, signal).then(
          (viewpoints) => {
            tilesCompleted++
            viewpointsFound += viewpoints.length
            onProgress?.({ tilesCompleted, tilesTotal: tiles.length, viewpointsFound })
            return viewpoints
          },
          (error) => {
            tilesCompleted++
            onProgress?.({ tilesCompleted, tilesTotal: tiles.length, viewpointsFound })
            throw error
          }
        )
      )
    )

    // A supersession-abort on any tile should still propagate as a real
    // rejection, same as a total failure below - the caller's staleness
    // guard (see getViewpoints) discards a stale rejection silently, but
    // only if it actually sees one, rather than a confusingly-partial
    // "result" for a viewport already left behind.
    for (const result of results) {
      if (result.status === 'rejected' && isAbortError(result.reason)) throw result.reason
    }

    const byId = new Map<string, Viewpoint>()
    let anyTileSucceeded = false
    for (const result of results) {
      if (result.status === 'fulfilled') {
        anyTileSucceeded = true
        for (const vp of result.value) byId.set(vp.id, vp)
      } else {
        console.warn('[coolSpotOrchestrator] a viewpoint tile failed (keeping the other tiles\' results):', result.reason)
      }
    }

    // Only a total failure needs to propagate - see getViewpoints' fallback
    // to computed-peaks-only when this throws. Some tiles failing while
    // others succeeded is exactly the case this is meant to tolerate.
    if (!anyTileSucceeded) {
      const firstRejection = results.find((result) => result.status === 'rejected')
      throw firstRejection?.status === 'rejected' ? firstRejection.reason : new Error('All viewpoint tile requests failed')
    }

    // Tiles are always full grid cells (see splitBBox), so they cover more
    // area than the viewport actually asked for - without this, panning a
    // little reveals spots that were already counted/listed while still
    // off-screen (fetched as part of a wider tile), which reads as the
    // search covering an area bigger than what's on screen. Trimming back
    // to the real bbox here keeps the wider tiles' caching benefit while
    // making results match what the viewport actually shows.
    return [...byId.values()].filter((vp) => isPointInBBox(vp, bbox))
  }

  // Computes likely scenic high points directly from elevation data, so
  // the app has something to show even where nobody has gotten around to
  // tagging a viewpoint in OSM (common in less-touristy/rural areas - see
  // candidateBuilder for how these get merged with OSM's tagged points).
  // Failures here are non-fatal: elevation is a nice-to-have on top of
  // OSM viewpoints, not a dependency they should be blocked by.
  async function getComputedPeaks(bbox: BBox, signal: AbortSignal): Promise<PeakCandidate[]> {
    // Different sources and grid sizes give different peaks, so each gets
    // its own cache entry. The plain Open-Meteo key is unchanged so
    // existing cached results keep working.
    const key = terrainTileLoader ? bboxKey(`computedPeaks:tiles${tileGridSize}`, bbox) : bboxKey('computedPeaks', bbox)
    const cached = await cache.get<PeakCandidate[]>(key)
    if (cached) {
      console.log(`[coolSpotOrchestrator] computed peaks: cache hit (${cached.length})`)
      return cached
    }

    if (terrainTileLoader) {
      try {
        const zoom = pickZoomForBBox(bbox)
        console.log(`[coolSpotOrchestrator] sampling ${tileGridSize}x${tileGridSize} grid from terrain tiles (z${zoom}) on device...`)
        const grid = buildSampleGrid(bbox, tileGridSize)
        const samples = await sampleElevationsFromTiles(grid, { zoom, loadTile: terrainTileLoader, signal })
        if (samples.some((s) => s.elevationMeters !== null)) {
          const peaks = findLocalMaxima(samples, tileGridSize)
          console.log(`[coolSpotOrchestrator] terrain tiles: ${samples.length} sample(s), ${peaks.length} local maxima`)
          await cache.set(key, peaks, ELEVATION_CACHE_TTL_MS)
          return peaks
        }
        console.warn('[coolSpotOrchestrator] terrain tiles returned no data, falling back to Open-Meteo')
      } catch (error) {
        if (isAbortError(error)) throw error
        console.warn('[coolSpotOrchestrator] terrain tiles failed, falling back to Open-Meteo:', error)
      }
    }

    try {
      console.log('[coolSpotOrchestrator] sampling elevation grid...')
      const grid = buildSampleGrid(bbox)
      const samples = await queryElevations(grid, { fetchImpl, signal })
      const peaks = findLocalMaxima(samples)
      console.log(`[coolSpotOrchestrator] elevation grid: ${samples.length} sample(s), ${peaks.length} local maxima`)
      // Saved under the Open-Meteo key, so a later tile success can still
      // replace it with the denser result.
      await cache.set(bboxKey('computedPeaks', bbox), peaks, ELEVATION_CACHE_TTL_MS)
      return peaks
    } catch (error) {
      if (isAbortError(error)) throw error
      console.warn('[coolSpotOrchestrator] computed peaks failed (continuing with OSM viewpoints only):', error)
      return []
    }
  }

  // Road-reachability and land-use exclusion are both "nice to have, not
  // load-bearing": if either fetch fails, we fall back to not filtering
  // on it at all (see roadReachability.ts / landUseFilter.ts) rather than
  // blocking the whole response on a secondary data source.
  // Snapped to the same fixed grid viewpoints tile against (see
  // snapBBoxToGrid), but kept as a single request rather than split into
  // several: these were previously single whole-viewport queries keyed by
  // the viewport's own (constantly shifting) bounds, so they never hit
  // cache across pans at all - snapping the query bbox itself to the grid
  // gets the same "small pans keep hitting the same cache key" benefit
  // without multiplying one query into several. (An earlier version of
  // this DID tile roads/land-use the same way viewpoints are tiled below,
  // but that turned one query each into up to eight - on top of
  // viewpoints' own tiles - and firing that many requests at once in a
  // single burst is exactly what triggers fresh rate-limiting on a pan
  // into brand new territory, the opposite of the goal.)
  // Roads and the gates on them come from one query (see buildRoadQuery).
  // getViewpoints and the gate overlay both ask for the same tile off the
  // same pan, so a second caller joins the in-flight fetch - same pattern
  // as inFlightExcludedLand. Throws on failure; callers decide the fallback.
  async function getRoadNetwork(bbox: BBox): Promise<RoadNetwork> {
    const snapped = snapBBoxToGrid(bbox)
    const key = bboxKey('roadNetwork', snapped)
    const cached = await cache.get<RoadNetwork>(key)
    if (cached) return cached

    let fetchPromise = inFlightRoads.get(key)
    if (!fetchPromise) {
      fetchPromise = (async () => {
        console.log('[coolSpotOrchestrator] querying roads...')
        const response = await queryOverpass(buildRoadQuery(snapped), { fetchImpl })
        const network = { roads: parseRoads(response), gates: parseGates(response) }
        console.log(`[coolSpotOrchestrator] roads: ${network.roads.length} segment(s), ${network.gates.length} gate(s)`)
        await cache.set(key, network, OSM_CACHE_TTL_MS)
        return network
      })()
      inFlightRoads.set(key, fetchPromise)
      fetchPromise.finally(() => inFlightRoads.delete(key)).catch(() => {})
    }
    return fetchPromise
  }

  async function getExcludedLandAreas(bbox: BBox, signal: AbortSignal): Promise<ExcludedLandArea[]> {
    const snapped = snapBBoxToGrid(bbox)
    const key = bboxKey('excludedLand', snapped)
    const cached = await cache.get<ExcludedLandArea[]>(key)
    if (cached) {
      console.log(`[coolSpotOrchestrator] excluded land: cache hit (${cached.length})`)
      return cached
    }

    let fetchPromise = inFlightExcludedLand.get(key)
    if (fetchPromise) {
      console.log('[coolSpotOrchestrator] excluded land: joining an already in-flight fetch for this area')
    } else {
      fetchPromise = (async () => {
        console.log('[coolSpotOrchestrator] querying land-use exclusions...')
        const response = await queryOverpass(buildLandUseQuery(snapped), { fetchImpl })
        const areas = parseExcludedLandAreas(response)
        console.log(`[coolSpotOrchestrator] excluded land: ${areas.length} area(s)`)
        await cache.set(key, areas, OSM_CACHE_TTL_MS)
        return areas
      })()
      inFlightExcludedLand.set(key, fetchPromise)
      fetchPromise.finally(() => inFlightExcludedLand.delete(key)).catch(() => {})
    }

    try {
      if (signal.aborted) throw new DOMException('Superseded by a newer viewport request', 'AbortError')
      return await fetchPromise
    } catch (error) {
      if (isAbortError(error)) throw error
      console.warn('[coolSpotOrchestrator] land-use query failed (continuing without exclusion filtering):', error)
      return []
    }
  }

  // NSW's government Land Tenure service (see nswLandTenureClient.ts) is a
  // raster classified image, not vector polygons - there's no single bbox
  // query that hands back "every private-land shape in this area" the way
  // getExcludedLandAreas' OSM query does. Point-sampling every candidate
  // individually is the only option, so each one gets its own cached
  // identify lookup instead of one bulk fetch. Best-effort like every other
  // deferred fetch here: a candidate a lookup couldn't resolve for (cache
  // miss + a failed request) just doesn't appear in the returned map, and
  // markExcludedTenure treats that as "don't exclude".
  async function getTenureForCandidates(
    candidates: Viewpoint[],
    signal: AbortSignal
  ): Promise<Map<string, NswTenureClass | null>> {
    const tenureByKey = new Map<string, NswTenureClass | null>()

    await Promise.allSettled(
      candidates.map(async (candidate) => {
        const key = tenureCacheKey(candidate)
        const cacheKey = `nswTenure:${key}`
        const cached = await cache.get<NswTenureClass | null>(cacheKey)
        if (cached !== undefined) {
          tenureByKey.set(key, cached)
          return
        }

        try {
          const tenure = await queryTenureClass(candidate, { fetchImpl, signal })
          await cache.set(cacheKey, tenure, NSW_TENURE_CACHE_TTL_MS)
          tenureByKey.set(key, tenure)
        } catch (error) {
          // Left out of the map entirely (not cached as a failure, and not
          // rethrown - a supersede-abort here just means this deferred,
          // best-effort lookup stops mattering, same as landUse/roads
          // above) so the next pan/refresh gets a fresh chance to resolve
          // it, rather than a transient network hiccup permanently reading
          // as "unknown".
          console.warn('[coolSpotOrchestrator] NSW tenure lookup failed for one candidate (continuing):', error)
        }
      })
    )

    return tenureByKey
  }

  async function getViewpoints(bbox: BBox, onProgress?: ViewpointsProgressCallback): Promise<Viewpoint[]> {
    currentRequest?.abort()
    const request = new AbortController()
    currentRequest = request

    // Critical path: OSM viewpoints first. Roads & land-use are deferred to
    // background - they load in parallel but don't block the response.
    let osmViewpoints: Viewpoint[] = []
    let osmFailed = false
    try {
      osmViewpoints = await getOsmViewpoints(bbox, request.signal, onProgress)
    } catch (error) {
      if (isAbortError(error)) throw error
      osmFailed = true
      console.warn('[coolSpotOrchestrator] OSM viewpoints failed:', error)
    }

    // Lazy elevation: skip the full-grid elevation sample+scan entirely when
    // OSM already tagged enough viewpoints in this tile. Computed peaks exist
    // to fill in areas OSM hasn't covered (see getComputedPeaks docs) - if
    // OSM already found a healthy number, the grid scan is pure extra
    // latency for marginal benefit. Below the threshold, an area is likely
    // under-tagged in OSM and the computed-peaks fallback earns its cost.
    const SKIP_ELEVATION_IF_OSM_COUNT_AT_LEAST = 5
    let computedPeaks: PeakCandidate[] = []
    if (osmViewpoints.length < SKIP_ELEVATION_IF_OSM_COUNT_AT_LEAST) {
      try {
        computedPeaks = await getComputedPeaks(bbox, request.signal)
      } catch (error) {
        if (isAbortError(error)) throw error
        console.warn('[coolSpotOrchestrator] computed peaks failed:', error)
      }
    } else {
      console.log(
        `[coolSpotOrchestrator] skipping elevation grid - OSM already found ${osmViewpoints.length} viewpoint(s)`
      )
    }

    const merged = mergeCandidates(osmViewpoints, computedPeaks)

    // An area with genuinely nothing in it is an empty result, not an error.
    if (merged.length === 0 && osmFailed) {
      throw new Error('Could not load viewpoints and no computed peaks were found')
    }

    // Land-use, NSW tenure, and roads are all awaited together before
    // returning. Roads used to be a deferred fire-and-forget fetch, on the
    // theory that road-reachability is just a "how good is this suggestion"
    // quality signal and could arrive stale on the first response, catching
    // up on a later pan. That reasoning doesn't hold up: `roads` was a plain
    // local variable, reset to [] every call, and scoreCandidates() below
    // ran synchronously right after *starting* the fetch, before its first
    // `await` inside had a chance to resolve - so every single call scored
    // against an empty roads list, permanently, not just "on the first
    // response." That's the exact same bug landUse/tenureByKey already hit
    // above (see git history) - it just showed up as every result saying
    // "distance to road unknown" instead of a filtering miss. Folding roads
    // into this same Promise.all fixes it while keeping the three fetches
    // running in parallel, same total latency as the two-way version before.
    const [landUse, tenureByKey, { roads, gates }] = await Promise.all([
      getExcludedLandAreas(bbox, request.signal),
      getTenureForCandidates(merged, request.signal),
      getRoadNetwork(bbox).catch((error: unknown): RoadNetwork => {
        console.warn('[coolSpotOrchestrator] road query failed (continuing without road-reachability filtering):', error)
        return { roads: [], gates: [] }
      })
    ])
    // Private/gated spots are flagged, not dropped - the UI lists them
    // under its "Private land" toggle.
    const landMarked = markExcludedTenure(markExcludedLand(merged, landUse), tenureByKey)
    const isGated = buildGatedCheck(roads, gates, snapBBoxToGrid(bbox))
    const scored = scoreCandidates(landMarked, roads).map((c) =>
      !c.restricted && c.distanceToRoadMeters !== null && isGated(c) ? { ...c, restricted: 'gated' as const } : c
    )
    const ranked = scored
      .filter((candidate) => isReachableByRoad(candidate.distanceToRoadMeters ?? null))
      .sort((a, b) => b.score - a.score)

    console.log(
      `[coolSpotOrchestrator] getViewpoints returning ${ranked.length} (${osmViewpoints.length} OSM, ${merged.length - osmViewpoints.length} computed)`
    )

    return ranked
  }

  // Exposed separately (rather than folded into getViewpoints' response
  // shape) so callers can show/hide the excluded-land overlay
  // independently of the main viewpoints fetch/cancellation lifecycle -
  // this is opt-in, occasional-use ("show me private land"), not part of
  // the core pan-and-load loop. Hits the same cache getViewpoints already
  // populated for the same bbox, so it's typically instant in practice.
  async function getExcludedLand(bbox: BBox): Promise<ExcludedLandArea[]> {
    const controller = new AbortController()
    return getExcludedLandAreas(bbox, controller.signal)
  }

  // For the map's gate overlay. A failed query throws so the caller keeps
  // whatever gates it was already showing.
  async function getGates(bbox: BBox): Promise<Gate[]> {
    return (await getRoadNetwork(bbox)).gates
  }

  // Photographer mode's pins: one query per snapped area, cached like roads.
  async function getLandmarks(bbox: BBox): Promise<Landmark[]> {
    const snapped = snapBBoxToGrid(bbox)
    const key = bboxKey('landmarks', snapped)
    const cached = await cache.get<Landmark[]>(key)
    if (cached) return cached
    const landmarks = parseLandmarks(await queryOverpass(buildLandmarkQuery(snapped), { fetchImpl }))
    await cache.set(key, landmarks, OSM_CACHE_TTL_MS)
    return landmarks
  }

  // Photographer mode: rings of candidate spots around the subject, each
  // checked for line of sight over the terrain and for a road nearby.
  async function findShots(subject: ShotSubject & { id: string; name: string }, camera: ShotCamera): Promise<Viewpoint[]> {
    if (!terrainTileLoader) throw new Error('Finding shots needs on-device terrain, which this browser cannot decode')
    currentRequest?.abort()
    const request = new AbortController()
    currentRequest = request

    const range = shotDistanceRange(subject.heightMeters, camera)
    if (range.min > range.max) return []
    const ringCount = 6
    const candidates: { lat: number; lng: number; distance: number; bearing: number }[] = []
    for (let r = 0; r < ringCount; r++) {
      const distance = range.min * (range.max / range.min) ** (r / (ringCount - 1))
      for (let b = 0; b < 360; b += 10) {
        candidates.push({ ...offsetPoint(subject.lat, subject.lng, b, distance), distance, bearing: b })
      }
    }
    const steps = 24
    const points = [{ lat: subject.lat, lng: subject.lng }]
    for (const c of candidates) {
      points.push(c)
      for (let i = 1; i < steps; i++) {
        const t = i / steps
        points.push({ lat: c.lat + (subject.lat - c.lat) * t, lng: c.lng + (subject.lng - c.lng) * t })
      }
    }
    const radiusDeg = range.max / 111_000
    const area: BBox = {
      south: subject.lat - radiusDeg,
      north: subject.lat + radiusDeg,
      west: subject.lng - radiusDeg / Math.cos((subject.lat * Math.PI) / 180),
      east: subject.lng + radiusDeg / Math.cos((subject.lat * Math.PI) / 180)
    }
    // DEM detail only goes so far (~30 m); z13 keeps short sight lines honest.
    const zoom = Math.max(pickZoomForBBox(area), 13)
    const [heights, roads] = await Promise.all([
      sampleElevationsFromTiles(points, { zoom, loadTile: terrainTileLoader, signal: request.signal }),
      getRoadNetwork(area).then((n) => n.roads).catch(() => [])
    ])
    const base = heights[0]?.elevationMeters
    if (base == null) throw new Error('No terrain data for this landmark')

    const scored: Viewpoint[] = []
    candidates.forEach((c, i) => {
      const at = 1 + i * steps
      const ground = heights[at]?.elevationMeters
      const between = heights.slice(at + 1, at + steps).map((h) => h.elevationMeters)
      if (ground == null || between.some((h) => h == null)) return
      const eye = ground + EYE_HEIGHT_M
      const visible = visibleFraction(eye, between as number[], c.distance, base, base + subject.heightMeters)
      if (visible < 0.5) return
      // Detail on the part of the subject actually in view, not the whole.
      const pixels = subjectRows(subject.heightMeters * visible, c.distance, camera)
      if (pixels < MIN_SUBJECT_ROWS) return
      const toRoad = distanceToNearestRoadMeters(c, roads)
      if (!isReachableByRoad(toRoad)) return
      const angle = (Math.atan2(base + subject.heightMeters / 2 - eye, c.distance) * 180) / Math.PI
      scored.push({
        id: `shot:${subject.id}:${c.bearing}:${Math.round(c.distance)}`,
        lat: c.lat,
        lng: c.lng,
        category: 'shot',
        name: `${c.distance >= 1000 ? `${(c.distance / 1000).toFixed(1)} km` : `${Math.round(c.distance / 10) * 10} m`} from ${subject.name}`,
        elevationMeters: Math.round(ground),
        tags: {},
        score: scoreShot(visible, c.distance, range.ideal, range, angle),
        distanceToRoadMeters: toRoad,
        shot: {
          subjectName: subject.name,
          subjectLat: subject.lat,
          subjectLng: subject.lng,
          bearingDeg: bearingDeg(c, subject),
          distanceMeters: Math.round(c.distance),
          visibleFraction: visible,
          subjectPixels: Math.round(pixels)
        }
      })
    })
    // Best first, then drop spots that repeat a better one's angle (within
    // 25 degrees) at a similar distance - the list should offer choices.
    scored.sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    const picked: Viewpoint[] = []
    for (const s of scored) {
      const similar = picked.some((p) => {
        const dBearing = Math.abs((((p.shot!.bearingDeg - s.shot!.bearingDeg) % 360) + 540) % 360 - 180)
        return dBearing < 25 && Math.abs(Math.log(p.shot!.distanceMeters / s.shot!.distanceMeters)) < 0.5
      })
      if (!similar) picked.push(s)
      if (picked.length === 8) break
    }
    return picked
  }

  return { getViewpoints, getExcludedLand, getGates, getLandmarks, findShots }
}
