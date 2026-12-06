/// <reference lib="webworker" />
import { createCoolSpotOrchestrator, type CoolSpotOrchestrator } from '@core/services/coolSpotOrchestrator'
import { MemoryCacheStore } from '@core/cache/MemoryCacheStore'
import { TieredCacheStore } from '@core/cache/TieredCacheStore'
import { IndexedDbCacheStore } from './IndexedDbCacheStore'
import { canDecodeTerrainTiles, loadTerrainTile } from './terrainTileLoader'
import { GRID_SIZE_FOR_TIER, measureDeviceTier, type DeviceTier } from './deviceCapability'
import type { PipelineRequest, PipelineResponse } from './pipelineProtocol'

// Runs the whole spot-finding pipeline (Overpass, terrain tiles, scoring,
// road reachability) off the main thread, so the map and bottom sheet
// stay smooth on phones while results are being worked out.
declare const self: DedicatedWorkerGlobalScope

let orchestrator: CoolSpotOrchestrator | null = null

function post(message: PipelineResponse): void {
  self.postMessage(message)
}

function init(storedTier: DeviceTier | null): void {
  let tier = storedTier
  if (!tier) {
    const measured = measureDeviceTier()
    tier = measured.tier
    console.log(`[pipeline.worker] device benchmark: ${Math.round(measured.opsPerMs)} ops/ms, ${measured.cores} cores -> ${tier}`)
    post({ type: 'tier', tier })
  }
  const useTiles = canDecodeTerrainTiles()
  const gridSize = GRID_SIZE_FOR_TIER[tier]
  console.log(`[pipeline.worker] on-device terrain: ${useTiles ? `${gridSize}x${gridSize} grid` : 'unavailable, using Open-Meteo'}`)
  orchestrator = createCoolSpotOrchestrator({
    fetchImpl: (input, init) => fetch(input, init),
    cache: new TieredCacheStore(new MemoryCacheStore(), new IndexedDbCacheStore()),
    terrainTileLoader: useTiles ? loadTerrainTile : undefined,
    elevationGridSize: gridSize
  })
}

self.onmessage = async (event: MessageEvent<PipelineRequest>) => {
  const message = event.data
  if (message.type === 'init') {
    init(message.storedTier)
    return
  }
  if (!orchestrator) init(null)
  const o = orchestrator as CoolSpotOrchestrator
  const { id } = message
  try {
    let result: unknown
    if (message.type === 'getViewpoints') {
      result = await o.getViewpoints(message.bbox, (progress) => post({ type: 'progress', id, progress }))
    } else if (message.type === 'getExcludedLand') {
      result = await o.getExcludedLand(message.bbox)
    } else {
      result = await o.getGates(message.bbox)
    }
    post({ type: 'result', id, result })
  } catch (error) {
    const e = error instanceof Error ? error : new Error(String(error))
    post({ type: 'error', id, name: e.name, message: e.message })
  }
}
