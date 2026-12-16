import { describe, expect, it } from 'vitest'
import { bearingDeg, MIN_SUBJECT_ROWS, offsetPoint, scoreShot, shotDistanceRange, subjectRows, visibleFraction } from './shotFinder'

const fullFrame50 = { sensorWidthMm: 36, sensorHeightMm: 24, focalLengthMm: 50, megapixels: 24 }

describe('shotDistanceRange', () => {
  it('puts a 100 m tower at 40% of a 50 mm full-frame frame about 520 m away', () => {
    const r = shotDistanceRange(100, fullFrame50)
    expect(r.ideal).toBeCloseTo(521, 0)
    expect(r.min).toBeLessThan(r.ideal)
    expect(r.max).toBeGreaterThan(r.ideal)
  })

  it('lets a higher-resolution sensor stand further back', () => {
    const low = shotDistanceRange(100, { ...fullFrame50, megapixels: 12 })
    const high = shotDistanceRange(100, { ...fullFrame50, megapixels: 60 })
    expect(high.max).toBeGreaterThan(low.max)
  })

  it('never searches past the distance where the subject drops below the minimum detail', () => {
    // 12 MP full frame at 50 mm: 2828 rows, so a 20 m monument has 300 rows at ~393 m.
    const camera = { ...fullFrame50, megapixels: 12 }
    const r = shotDistanceRange(20, camera)
    expect(r.max).toBeCloseTo(393, 0)
    expect(subjectRows(20, r.max, camera)).toBeCloseTo(MIN_SUBJECT_ROWS, 0)
    expect(r.ideal).toBeLessThanOrEqual(r.max)
  })

  it('returns an empty range when the camera cannot resolve the subject at all', () => {
    // 5 m statue, 12 MP phone-sized wide lens: too small even at the closest spot.
    const r = shotDistanceRange(5, { sensorWidthMm: 9.8, sensorHeightMm: 7.3, focalLengthMm: 4, megapixels: 12 })
    expect(r.min).toBeGreaterThan(r.max)
  })

  it('keeps distances inside the search radius', () => {
    const r = shotDistanceRange(2000, { ...fullFrame50, focalLengthMm: 600 })
    expect(r.max).toBe(5000)
  })
})

describe('offsetPoint and bearingDeg', () => {
  it('round-trips a bearing', () => {
    const from = { lat: -33.86, lng: 151.2 }
    const to = offsetPoint(from.lat, from.lng, 70, 2000)
    expect(bearingDeg(from, to)).toBeCloseTo(70, 0)
  })
})

describe('visibleFraction', () => {
  it('sees all of the subject over flat ground', () => {
    expect(visibleFraction(101.7, [100, 100, 100], 1000, 100, 200)).toBe(1)
  })

  it('loses the bottom half behind a ridge halfway', () => {
    // Ridge at 500 m rises 75 m above the eye: hides up to eye + 150 m at 1 km.
    const f = visibleFraction(100, [100, 175, 100], 1000, 100, 400)
    expect(f).toBeCloseTo(0.5, 1)
  })

  it('sees nothing when the ridge is above the top', () => {
    expect(visibleFraction(100, [100, 400, 100], 1000, 100, 200)).toBe(0)
  })
})

describe('scoreShot', () => {
  it('prefers a visible, well-framed, level shot', () => {
    const range = { min: 200, max: 1000 }
    const good = scoreShot(1, 400, 400, range, 2)
    expect(good).toBeCloseTo(1)
    expect(scoreShot(0.3, 400, 400, range, 2)).toBeLessThan(good)
    expect(scoreShot(1, 1000, 400, range, 2)).toBeLessThan(good)
    expect(scoreShot(1, 400, 400, range, -40)).toBeLessThan(good)
  })
})
