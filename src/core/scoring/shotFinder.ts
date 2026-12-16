// Photographer mode: where to stand to shoot a landmark with a given camera.
// Pure maths only - the orchestrator supplies terrain heights and roads.

export interface ShotCamera {
  sensorWidthMm: number
  sensorHeightMm: number
  focalLengthMm: number
  megapixels: number
}

export interface ShotSubject {
  lat: number
  lng: number
  heightMeters: number
}

const EARTH_RADIUS_M = 6_371_000
// Standard atmospheric refraction coefficient - light bends a little over
// the horizon, so the effective earth is larger than the real one.
const REFRACTION_K = 0.13
export const EYE_HEIGHT_M = 1.7
// Subject height as a share of the frame height: clearly the subject, with
// room for its setting.
const IDEAL_FILL = 0.4
// Closer than this and the subject overflows the frame.
const MAX_FILL = 0.9
// Fewest pixel rows on the subject for a usable crop.
export const MIN_SUBJECT_ROWS = 300
// shortcut: road lookups and Overpass bboxes get slow past this radius;
// raise it if long-lens landform shots keep running into the cap.
export const MAX_SHOT_DISTANCE_M = 5000
const MIN_SHOT_DISTANCE_M = 120

// Pixel rows the subject's height covers in a landscape frame at this
// distance (the height runs along the sensor's short side).
export function subjectRows(subjectHeightM: number, distanceM: number, camera: ShotCamera): number {
  const span = camera.sensorHeightMm / camera.focalLengthMm // 2 tan(vfov/2)
  const rows = Math.sqrt((camera.megapixels * 1e6 * camera.sensorHeightMm) / camera.sensorWidthMm)
  return (subjectHeightM / (distanceM * span)) * rows
}

// min > max means this camera can't get a usable shot of the subject from
// the distances searched (too small or too far to resolve).
export function shotDistanceRange(subjectHeightM: number, camera: ShotCamera): { min: number; ideal: number; max: number } {
  const span = camera.sensorHeightMm / camera.focalLengthMm
  const clamp = (d: number): number => Math.min(MAX_SHOT_DISTANCE_M, Math.max(MIN_SHOT_DISTANCE_M, d))
  // Furthest spot that still puts MIN_SUBJECT_ROWS on the subject: more
  // megapixels or a longer lens let you stand further back and crop in.
  // Not raised to the closest distance: below it the range comes out empty.
  const max = Math.min(MAX_SHOT_DISTANCE_M, subjectRows(subjectHeightM, 1, camera) / MIN_SUBJECT_ROWS)
  return {
    min: clamp(subjectHeightM / (MAX_FILL * span)),
    ideal: Math.min(clamp(subjectHeightM / (IDEAL_FILL * span)), max),
    max
  }
}

// Small-distance destination point (equirectangular - fine within 5 km).
export function offsetPoint(lat: number, lng: number, bearingDeg: number, distanceM: number): { lat: number; lng: number } {
  const b = (bearingDeg * Math.PI) / 180
  const dLat = (distanceM * Math.cos(b)) / EARTH_RADIUS_M
  const dLng = (distanceM * Math.sin(b)) / (EARTH_RADIUS_M * Math.cos((lat * Math.PI) / 180))
  return { lat: lat + (dLat * 180) / Math.PI, lng: lng + (dLng * 180) / Math.PI }
}

export function bearingDeg(from: { lat: number; lng: number }, to: { lat: number; lng: number }): number {
  const toRad = Math.PI / 180
  const y = Math.sin((to.lng - from.lng) * toRad) * Math.cos(to.lat * toRad)
  const x =
    Math.cos(from.lat * toRad) * Math.sin(to.lat * toRad) -
    Math.sin(from.lat * toRad) * Math.cos(to.lat * toRad) * Math.cos((to.lng - from.lng) * toRad)
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

// Share of the subject (base to top) visible from the eye, given terrain
// heights sampled at even steps between the two (endpoints excluded).
// Earth curvature drops far terrain and the subject below the eye's line.
export function visibleFraction(eyeM: number, between: number[], distanceM: number, subjectBaseM: number, subjectTopM: number): number {
  const drop = (d: number): number => (d * d * (1 - REFRACTION_K)) / (2 * EARTH_RADIUS_M)
  const baseAtSubject = subjectBaseM - drop(distanceM)
  const topAtSubject = subjectTopM - drop(distanceM)
  // Lowest point on the subject still visible over each obstacle.
  let hiddenBelow = baseAtSubject
  between.forEach((h, i) => {
    const d = (distanceM * (i + 1)) / (between.length + 1)
    const slope = (h - drop(d) - eyeM) / d
    hiddenBelow = Math.max(hiddenBelow, eyeM + slope * distanceM)
  })
  const height = topAtSubject - baseAtSubject
  return height > 0 ? Math.max(0, Math.min(1, (topAtSubject - hiddenBelow) / height)) : 0
}

// 0..1. Visibility dominates; then how close the framing is to ideal, then a
// mild preference for looking level or slightly up over steeply down.
export function scoreShot(visible: number, distanceM: number, idealM: number, rangeM: { min: number; max: number }, elevationAngleDeg: number): number {
  const spread = Math.max(Math.log(rangeM.max / rangeM.min), 0.1)
  const framing = Math.max(0, 1 - Math.abs(Math.log(distanceM / idealM)) / spread)
  const angle = elevationAngleDeg >= -8 && elevationAngleDeg <= 15 ? 1 : Math.max(0, 1 - (Math.abs(elevationAngleDeg) - 15) / 30)
  return 0.6 * visible + 0.25 * framing + 0.15 * angle
}
