import { describe, expect, it, vi } from 'vitest'
import { decodeTerrarium, lngLatToTileFraction, pickZoomForBBox, sampleElevationsFromTiles, type DecodedTile } from './terrainTiles'

function encode(meters: number): [number, number, number] {
  const v = meters + 32768
  const r = Math.floor(v / 256)
  const g = Math.floor(v % 256)
  const b = Math.round((v - Math.floor(v)) * 256)
  return [r, g, b]
}

// A tile whose height rises 1 m per pixel column, so a sampled value
// tells us exactly which pixel was read.
function rampTile(size = 256): DecodedTile {
  const data = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r, g, b] = encode(100 + x)
      const i = (y * size + x) * 4
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
      data[i + 3] = 255
    }
  }
  return { width: size, height: size, data }
}

describe('decodeTerrarium', () => {
  it('round-trips heights including below sea level', () => {
    for (const m of [0, 1234, 2228.5, -50]) {
      expect(decodeTerrarium(...encode(m))).toBeCloseTo(m, 2)
    }
  })
})

describe('lngLatToTileFraction', () => {
  it('maps lng/lat 0,0 to the centre of the world at any zoom', () => {
    expect(lngLatToTileFraction(0, 0, 3)).toEqual({ x: 4, y: 4 })
  })

  it('puts the Blue Mountains in the expected z10 tile', () => {
    const f = lngLatToTileFraction(150.3, -33.7, 10)
    expect(Math.floor(f.x)).toBe(939)
    expect(Math.floor(f.y)).toBe(613)
  })
})

describe('pickZoomForBBox', () => {
  it('uses a high zoom for a small viewport and caps it at 12', () => {
    expect(pickZoomForBBox({ west: 150.3, east: 150.31, south: -33.71, north: -33.7 })).toBe(12)
  })

  it('uses a low zoom for a whole-state viewport', () => {
    expect(pickZoomForBBox({ west: 141, east: 154, south: -37, north: -28 })).toBe(6)
  })
})

describe('sampleElevationsFromTiles', () => {
  it('loads each tile once and reads the right pixel', async () => {
    const loadTile = vi.fn(async () => rampTile())
    // Both points are in the western z1 tile (x = 0).
    const samples = await sampleElevationsFromTiles(
      [
        { lat: 10, lng: -180 },
        { lat: 10, lng: -90 }
      ],
      { zoom: 1, loadTile }
    )
    expect(loadTile).toHaveBeenCalledTimes(1)
    expect(samples[0].elevationMeters).toBe(100) // column 0
    expect(samples[1].elevationMeters).toBe(100 + 128) // half way across
  })

  it('returns null for points whose tile failed, keeping the rest', async () => {
    const loadTile = vi.fn(async (_z: number, x: number) => {
      if (x === 1) throw new Error('404')
      return rampTile()
    })
    const samples = await sampleElevationsFromTiles(
      [
        { lat: 10, lng: -90 },
        { lat: 10, lng: 90 }
      ],
      { zoom: 1, loadTile }
    )
    expect(samples[0].elevationMeters).not.toBeNull()
    expect(samples[1].elevationMeters).toBeNull()
  })

  it('propagates aborts instead of swallowing them', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' })
    await expect(
      sampleElevationsFromTiles([{ lat: 0, lng: 0 }], { zoom: 1, loadTile: async () => Promise.reject(abort) })
    ).rejects.toThrow('aborted')
  })
})
