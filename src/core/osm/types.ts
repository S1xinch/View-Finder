export type ViewpointCategory = 'viewpoint' | 'peak' | 'alpine_hut' | 'computed_peak' | 'shot'

// Photographer mode result - see core/scoring/shotFinder.ts.
export interface ShotInfo {
  subjectName: string
  subjectLat: number
  subjectLng: number
  // From the spot toward the subject.
  bearingDeg: number
  distanceMeters: number
  visibleFraction: number
  // Pixel rows on the visible part of the subject with the saved camera.
  subjectPixels: number
}

export interface Viewpoint {
  id: string
  lat: number
  lng: number
  category: ViewpointCategory
  name?: string
  elevationMeters?: number
  tags: Record<string, string>
  // Populated by core/scoring/coolSpotScore.ts once road/land-use data is
  // available (Phase 4). Optional because earlier-phase code (existing
  // tests, candidateBuilder's merge step before scoring runs) still
  // constructs plain Viewpoints without them.
  score?: number
  distanceToRoadMeters?: number | null
  // Set instead of dropping the spot, so the UI can still list it under
  // "Private land": on farmland/private land, or behind a locked/private
  // gate (core/scoring/gateReachability.ts).
  restricted?: 'private_land' | 'gated'
  shot?: ShotInfo
}
