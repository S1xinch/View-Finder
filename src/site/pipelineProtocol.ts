import type { BBox, ViewpointsProgress } from '@shared/ipcContract'
import type { DeviceTier } from './deviceCapability'

export type PipelineRequest =
  | { type: 'init'; storedTier: DeviceTier | null }
  | { type: 'getViewpoints'; id: number; bbox: BBox }
  | { type: 'getExcludedLand'; id: number; bbox: BBox }
  | { type: 'getGates'; id: number; bbox: BBox }

export type PipelineResponse =
  | { type: 'tier'; tier: DeviceTier }
  | { type: 'progress'; id: number; progress: ViewpointsProgress }
  | { type: 'result'; id: number; result: unknown }
  | { type: 'error'; id: number; name: string; message: string }
