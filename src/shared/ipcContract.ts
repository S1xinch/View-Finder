// Types shared across main, preload, and renderer for the typed IPC surface.
// Kept fully dependency-free (no imports at all) so it can sit in both the
// node (main/preload/core) and web (renderer) TypeScript projects without
// pulling either into the other's compile boundary. These shapes mirror
// src/core/geo/types.ts and src/core/osm/types.ts; TS's structural typing
// means values from core satisfy these without any import needed.

export interface BBox {
  west: number
  south: number
  east: number
  north: number
}

export type ViewpointCategory = 'viewpoint' | 'peak' | 'alpine_hut' | 'computed_peak' | 'dropped_pin' | 'shot'

// Mirrors core/osm/types.ts ShotInfo.
export interface ShotInfo {
  subjectName: string
  subjectLat: number
  subjectLng: number
  bearingDeg: number
  distanceMeters: number
  visibleFraction: number
  // Pixel rows on the visible part of the subject with the saved camera.
  subjectPixels: number
}

// What findShots needs about the subject and the camera.
export interface ShotSubject {
  id: string
  name: string
  lat: number
  lng: number
  heightMeters: number
}

export interface ShotCamera {
  sensorWidthMm: number
  sensorHeightMm: number
  focalLengthMm: number
  megapixels: number
}

export interface Viewpoint {
  id: string
  lat: number
  lng: number
  category: ViewpointCategory
  name?: string
  elevationMeters?: number
  tags: Record<string, string>
  score?: number
  distanceToRoadMeters?: number | null
  // 'reported' only ever comes from the user's own correction (renderer
  // state/store.ts accessReports), never from core/.
  restricted?: 'private_land' | 'gated' | 'reported'
  shot?: ShotInfo
}

// A closed ring of [lng, lat] pairs (first and last point equal) - a
// farmland or private-access polygon a candidate got excluded for landing
// inside (see core/scoring/landUseFilter.ts).
export interface ExcludedLandArea {
  ring: [number, number][]
}

// A gate on a car-accessible road - see core/osm/roadQueries.ts.
export interface Gate {
  id: number
  lat: number
  lng: number
  closed: boolean
}

// A notable structure or landform - see core/osm/landmarkQueries.ts.
export type LandmarkKind =
  | 'tower'
  | 'lighthouse'
  | 'bridge'
  | 'castle'
  | 'monument'
  | 'building'
  | 'attraction'
  | 'volcano'
  | 'cliff'
  | 'rock'
  | 'arch'
  | 'waterfall'
  | 'gorge'

export interface Landmark {
  id: string
  name: string
  lat: number
  lng: number
  kind: LandmarkKind
  heightMeters: number
  heightEstimated: boolean
}

export type AppPlatform = 'win32' | 'darwin' | 'linux' | 'web'

export interface AppInfo {
  name: string
  version: string
  platform: AppPlatform
}

export interface LatLng {
  lat: number
  lng: number
}

export interface RouteStep {
  instruction: string
  distanceMeters: number
  type: string
  modifier?: string
  location: [number, number]
}

export interface RouteResult {
  coordinates: [number, number][]
  distanceMeters: number
  durationSeconds: number
  steps: RouteStep[]
  alternatives?: RouteResult[]
}

export interface PlaceBoundingBox {
  south: number
  north: number
  west: number
  east: number
}

export interface PlaceResult {
  id: string
  name: string
  lat: number
  lng: number
  boundingBox?: PlaceBoundingBox
}

// Mirrors core/services/coolSpotOrchestrator.ts's own ViewpointsProgress -
// see that file for what each field means and why viewpointsFound is only
// approximate.
export interface ViewpointsProgress {
  tilesCompleted: number
  tilesTotal: number
  viewpointsFound: number
}

export interface ViewFinderApi {
  getAppInfo: () => Promise<AppInfo>
  getViewpoints: (bbox: BBox, onProgress?: (progress: ViewpointsProgress) => void) => Promise<Viewpoint[]>
  getExcludedLand: (bbox: BBox) => Promise<ExcludedLandArea[]>
  getGates: (bbox: BBox) => Promise<Gate[]>
  getLandmarks: (bbox: BBox) => Promise<Landmark[]>
  findShots: (subject: ShotSubject, camera: ShotCamera) => Promise<Viewpoint[]>
  getRoute: (from: LatLng, to: LatLng) => Promise<RouteResult>
  searchPlaces: (query: string) => Promise<PlaceResult[]>
}
