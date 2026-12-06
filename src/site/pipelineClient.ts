import type { BBox, ViewFinderApi, ViewpointsProgress } from '@shared/ipcContract'
import { readStoredTier, storeTier } from './deviceCapability'
import type { PipelineRequest, PipelineResponse } from './pipelineProtocol'

type PipelineApi = Pick<ViewFinderApi, 'getViewpoints' | 'getExcludedLand' | 'getGates'>

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  onProgress?: (progress: ViewpointsProgress) => void
}

// Main-thread side of pipeline.worker.ts. Returns null if a module worker
// can't be started (very old browsers), so webApi can fall back to running
// the pipeline in the page as before.
export function createPipelineClient(): PipelineApi | null {
  let worker: Worker
  try {
    worker = new Worker(new URL('./pipeline.worker.ts', import.meta.url), { type: 'module', name: 'view-finder-pipeline' })
  } catch (error) {
    console.warn('[pipeline] worker unavailable, running in page:', error)
    return null
  }

  let nextId = 1
  const pending = new Map<number, Pending>()

  worker.onmessage = (event: MessageEvent<PipelineResponse>) => {
    const message = event.data
    if (message.type === 'tier') {
      storeTier(message.tier)
      return
    }
    const entry = pending.get(message.id)
    if (!entry) return
    if (message.type === 'progress') {
      entry.onProgress?.(message.progress)
      return
    }
    pending.delete(message.id)
    if (message.type === 'result') {
      entry.resolve(message.result)
    } else {
      // Keep the error's name so the UI still recognises a superseded
      // request as an AbortError, exactly as when it ran in the page.
      const error = new Error(message.message)
      error.name = message.name
      entry.reject(error)
    }
  }

  worker.onerror = (event) => {
    console.warn('[pipeline] worker error:', event.message)
    for (const entry of pending.values()) entry.reject(new Error(`Pipeline worker failed: ${event.message}`))
    pending.clear()
  }

  const send = (message: PipelineRequest): void => worker.postMessage(message)
  send({ type: 'init', storedTier: readStoredTier() })

  function call<T>(type: 'getViewpoints' | 'getExcludedLand' | 'getGates', bbox: BBox, onProgress?: (p: ViewpointsProgress) => void): Promise<T> {
    const id = nextId++
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject, onProgress })
      // bbox may be a MapLibre-derived object; send a plain copy.
      send({ type, id, bbox: { west: bbox.west, south: bbox.south, east: bbox.east, north: bbox.north } })
    })
  }

  return {
    getViewpoints: (bbox, onProgress) => call('getViewpoints', bbox, onProgress),
    getExcludedLand: (bbox) => call('getExcludedLand', bbox),
    getGates: (bbox) => call('getGates', bbox)
  }
}
