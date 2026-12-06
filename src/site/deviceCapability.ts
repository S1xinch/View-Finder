// Decides how hard the website can push on-device work. Safari doesn't
// expose the iPhone model, and newer iPhones share screen sizes with older
// ones, so this measures the device instead: a short CPU benchmark plus
// the reported core count. The result is cached so it only runs once.

export type DeviceTier = 'high' | 'standard'

// Sample grid per side for on-device terrain elevation. Even "standard"
// is well above the old 10x10 Open-Meteo grid, since reading tile pixels
// costs almost nothing.
export const GRID_SIZE_FOR_TIER: Record<DeviceTier, number> = {
  high: 48,
  standard: 24
}

const STORAGE_KEY = 'view-finder-device-tier-v1'
// Benchmark iterations done per millisecond at or above which a device
// counts as "high". Initial guess from desktop/laptop-class numbers;
// needs tuning against a real iPhone 17 and an older iPhone.
const HIGH_TIER_OPS_PER_MS = 60_000
const BENCH_ITERATIONS = 3_000_000

function runBenchmark(): number {
  let acc = 0
  const start = performance.now()
  for (let i = 0; i < BENCH_ITERATIONS; i++) {
    acc += Math.sqrt(i) * Math.sin(i)
  }
  const elapsed = Math.max(0.1, performance.now() - start)
  // Keep acc observable so the loop can't be optimised away.
  if (acc === Number.POSITIVE_INFINITY) console.log(acc)
  return BENCH_ITERATIONS / elapsed
}

// Worker-safe: no storage access here (workers have no localStorage).
export function measureDeviceTier(): { tier: DeviceTier; opsPerMs: number; cores: number } {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 1 : 1
  const opsPerMs = runBenchmark()
  const tier: DeviceTier = opsPerMs >= HIGH_TIER_OPS_PER_MS && cores >= 6 ? 'high' : 'standard'
  return { tier, opsPerMs, cores }
}

// Main thread only.
export function readStoredTier(): DeviceTier | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    return value === 'high' || value === 'standard' ? value : null
  } catch {
    return null
  }
}

export function storeTier(tier: DeviceTier): void {
  try {
    localStorage.setItem(STORAGE_KEY, tier)
  } catch {
    // Private mode or storage full: just re-measure next visit.
  }
}
