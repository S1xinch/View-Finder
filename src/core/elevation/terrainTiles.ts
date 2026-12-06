import type { BBox } from '../geo/types'
import type { ElevationSample, LatLng } from './types'

// On-device elevation: instead of asking Open-Meteo for each grid point,
// download free Terrarium-encoded terrain tiles (AWS Open Data, Mapzen's
// global DEM, CORS-enabled, no API key) and read heights straight out of
// the pixels on the device. One tile covers thousands of sample points,
// so a much denser grid costs a handful of image downloads instead of
// many rate-limited API calls.
export const TERRARIUM_TILE_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'

// Terrarium tiles exist up to z15, but the underlying DEM in most places
// (SRTM, ~30 m) gains nothing past z12, where one pixel is already ~30 m
// at Sydney's latitude.
const MAX_ZOOM = 12
const MIN_ZOOM = 5
// Keep a viewport to roughly a 3x3 block of tiles at most.
const MAX_TILES_ACROSS = 3

// Raw RGBA pixels of one decoded tile. core/ can't decode PNGs itself
// (no DOM), so each platform supplies a loader - see src/site/terrainTileLoader.ts.
export interface DecodedTile {
  width: number
  height: number
  data: Uint8ClampedArray
}

export type TerrainTileLoader = (z: number, x: number, y: number, signal?: AbortSignal) => Promise<DecodedTile>

export function decodeTerrarium(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768
}

export function lngLatToTileFraction(lng: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z
  const latRad = (lat * Math.PI) / 180
  return {
    x: ((lng + 180) / 360) * n,
    y: ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  }
}

export function pickZoomForBBox(bbox: BBox): number {
  const lngSpan = Math.max(1e-6, bbox.east - bbox.west)
  const z = Math.floor(Math.log2((MAX_TILES_ACROSS * 360) / lngSpan))
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z))
}

export async function sampleElevationsFromTiles(
  points: LatLng[],
  options: { zoom: number; loadTile: TerrainTileLoader; signal?: AbortSignal }
): Promise<ElevationSample[]> {
  const { zoom, loadTile, signal } = options
  const located = points.map((p) => {
    const f = lngLatToTileFraction(p.lng, p.lat, zoom)
    const tx = Math.floor(f.x)
    const ty = Math.floor(f.y)
    return { p, tx, ty, fx: f.x - tx, fy: f.y - ty, key: `${tx}/${ty}` }
  })

  // Load each distinct tile once. A tile that fails leaves its points as
  // null rather than failing the whole grid - findLocalMaxima already
  // skips nulls.
  const tiles = new Map<string, Promise<DecodedTile | null>>()
  for (const l of located) {
    if (!tiles.has(l.key)) {
      tiles.set(
        l.key,
        loadTile(zoom, l.tx, l.ty, signal).catch((error) => {
          if (error instanceof Error && error.name === 'AbortError') throw error
          return null
        })
      )
    }
  }

  const decoded = new Map<string, DecodedTile | null>()
  await Promise.all([...tiles].map(async ([key, promise]) => decoded.set(key, await promise)))

  return located.map(({ p, fx, fy, key }) => {
    const tile = decoded.get(key)
    if (!tile) return { lat: p.lat, lng: p.lng, elevationMeters: null }
    const px = Math.min(tile.width - 1, Math.floor(fx * tile.width))
    const py = Math.min(tile.height - 1, Math.floor(fy * tile.height))
    const i = (py * tile.width + px) * 4
    const elevation = decodeTerrarium(tile.data[i], tile.data[i + 1], tile.data[i + 2])
    return { lat: p.lat, lng: p.lng, elevationMeters: Number.isFinite(elevation) ? elevation : null }
  })
}
