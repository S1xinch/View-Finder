import { TERRARIUM_TILE_URL, type DecodedTile, type TerrainTileLoader } from '@core/elevation/terrainTiles'

// Browser decoder for core/'s terrain tiles: fetch the PNG, decode it off
// the main thread with createImageBitmap, and read the raw pixels from an
// OffscreenCanvas. Works inside a Web Worker (that's where the website
// runs it - see pipeline.worker.ts) and on the main thread as a fallback.

// Decoded tiles are 256 KB each; keeping the last 32 (~8 MB) means panning
// around one area doesn't re-download or re-decode anything.
const MAX_CACHED_TILES = 32
const tileCache = new Map<string, Promise<DecodedTile>>()

function makeCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

async function fetchAndDecode(url: string, signal?: AbortSignal): Promise<DecodedTile> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`Terrain tile request failed: ${response.status} ${response.statusText}`)
  const blob = await response.blob()
  // Heights are packed into the RGB values, so any colour conversion or
  // alpha premultiplication would corrupt them.
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  try {
    const canvas = makeCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
      | OffscreenCanvasRenderingContext2D
      | CanvasRenderingContext2D
      | null
    if (!ctx) throw new Error('2D canvas unavailable for terrain tile decoding')
    ctx.drawImage(bitmap, 0, 0)
    const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height)
    return { data, width, height }
  } finally {
    bitmap.close()
  }
}

export const loadTerrainTile: TerrainTileLoader = (z, x, y, signal) => {
  const key = `${z}/${x}/${y}`
  const cached = tileCache.get(key)
  if (cached) {
    // Refresh recency.
    tileCache.delete(key)
    tileCache.set(key, cached)
    return cached
  }

  const url = TERRARIUM_TILE_URL.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))
  const promise = fetchAndDecode(url, signal)
  tileCache.set(key, promise)
  // A failed or aborted load must not stay cached.
  promise.catch(() => tileCache.delete(key))
  while (tileCache.size > MAX_CACHED_TILES) {
    const oldest = tileCache.keys().next().value
    if (oldest === undefined) break
    tileCache.delete(oldest)
  }
  return promise
}

export function canDecodeTerrainTiles(): boolean {
  return typeof createImageBitmap === 'function' && (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined')
}
