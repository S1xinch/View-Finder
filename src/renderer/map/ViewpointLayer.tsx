import { useEffect, useRef } from 'react'
import { Popup } from 'maplibre-gl'
import type { GeoJSONSource, Map as MapLibreMap, MapLayerMouseEvent, MapMouseEvent, MapTouchEvent } from 'maplibre-gl'
import { useViewFinderStore, useWithAccessReports } from '../state/store'
import { CATEGORY_LABEL, formatCoordinates } from './categoryStyle'
import { CATEGORY_COLORS } from '../themes'
import { buildMapsAppLinks } from '../utils/mapLinks'
import { escapeHtml } from '../utils/html'
import { goldenHours, lightingFor } from '../utils/sun'
import { describeSunset, fetchConditions, formatClock, type Conditions } from '../utils/conditions'
import type { Viewpoint, ViewpointCategory } from '@shared/ipcContract'

const SOURCE_ID = 'viewpoints'
const LAYER_ID = 'viewpoints-pins'
const DIRECTIONS_BUTTON_CLASS = 'vf-popup__directions'
const OPEN_IN_CLASS = 'vf-popup__open-in'
const SAVE_BUTTON_CLASS = 'vf-popup__save'
const REMOVE_BUTTON_CLASS = 'vf-popup__remove'
const CONDITIONS_CLASS = 'vf-popup__conditions'
const ACCESS_BUTTON_CLASS = 'vf-popup__access-button'

// Press and hold (mouse or touch) drops a pin; a plain click/tap stays one.
const LONG_PRESS_MS = 500
const LONG_PRESS_SLOP_PX = 10
// A mouse event this soon after a touch came from that touch, not a mouse.
const TOUCH_CLICK_WINDOW_MS = 800

const saveLabel = (saved: boolean): string => (saved ? '★ Saved' : '☆ Save')

// Capped at 3x - a pin only needs to look crisp, not consume 4x+ the
// raster memory on very-high-DPI devices for no visible benefit.
const PIN_PIXEL_RATIO = Math.min(window.devicePixelRatio || 1, 3)

function iconIdFor(category: ViewpointCategory): string {
  return `vf-pin-${category}`
}

// Same teardrop silhouette (viewBox 0,0,26,34) the old per-marker DOM
// element used, now rasterized once per category and registered as a
// MapLibre image instead of built as a real DOM element for every pin.
// Hundreds of DOM markers each need repositioning via a synchronous
// main-thread style write on *every* pan/zoom frame - a well-known
// MapLibre performance trap, and the actual cause of "pins lag behind
// while panning quickly". A symbol layer's icons are drawn from a single
// GPU buffer alongside the rest of the map, with zero per-marker
// main-thread work during a pan - the map's own basemap tiles already
// render this way. The drop-shadow is baked into the raster (canvas
// shadow* properties) since a symbol layer can't apply a CSS filter per
// icon the way the old DOM version's .vf-pin class did.
function buildPinIcon(color: string, pixelRatio: number): { width: number; height: number; data: Uint8ClampedArray } {
  const width = Math.round(26 * pixelRatio)
  const height = Math.round(34 * pixelRatio)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  // Only fails in a context without 2D canvas support at all (never in
  // any real browser this app targets) - an empty transparent icon is a
  // harmless fallback rather than a hard crash.
  if (!ctx) return { width, height, data: new Uint8ClampedArray(width * height * 4) }

  ctx.scale(pixelRatio, pixelRatio)
  const pinPath = new Path2D('M13 0C5.82 0 0 5.82 0 13c0 9.75 13 21 13 21s13-11.25 13-21C26 5.82 20.18 0 13 0z')

  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.35)'
  ctx.shadowBlur = 3
  ctx.shadowOffsetY = 2
  ctx.fillStyle = color
  ctx.fill(pinPath)
  ctx.restore()

  ctx.beginPath()
  ctx.arc(13, 12, 4.5, 0, Math.PI * 2)
  ctx.fillStyle = '#ffffff'
  ctx.fill()

  return { width, height, data: ctx.getImageData(0, 0, width, height).data }
}

const isSaved = (vp: Viewpoint): boolean => useViewFinderStore.getState().savedSpots.some((s) => s.id === vp.id)

function toFeatureCollection(viewpoints: Viewpoint[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: viewpoints.map((vp) => ({
      type: 'Feature',
      // vp.id is a string like "osm:node:12345" - GeoJSON sources require
      // integer feature ids internally (geojson-vt) and silently replace any
      // non-integer id with an auto-generated sequential one, so a real click
      // handler reading e.features[0].id back would never see this value.
      // Carried in properties instead, which preserve arbitrary strings as-is.
      properties: {
        id: vp.id,
        icon: iconIdFor(vp.category),
        estimated: vp.category === 'computed_peak',
        restricted: vp.restricted !== undefined
      },
      geometry: { type: 'Point', coordinates: [vp.lng, vp.lat] }
    }))
  }
}

// The card for a spot or the dropped pin. closeOnClick is off for the dropped
// pin's own card: on touch, the press-and-hold that dropped it can be
// followed by a click that would close it straight away - the map click
// handler below closes it instead.
function openSpotPopup(map: MapLibreMap, vp: Viewpoint, closeOnClick = true): Popup {
  const popup = new Popup({ closeButton: true, closeOnClick, className: 'vf-popup', offset: 26 })
    .setLngLat([vp.lng, vp.lat])
    .setHTML(buildPopupHtml(vp, isSaved(vp)))
    .addTo(map)

  const popupEl = popup.getElement()
  popupEl.querySelector(`.${DIRECTIONS_BUTTON_CLASS}`)?.addEventListener('click', () => {
    useViewFinderStore.getState().requestRoute(vp)
    popup.remove()
  })
  const saveButton = popupEl.querySelector<HTMLButtonElement>(`.${SAVE_BUTTON_CLASS}`)
  saveButton?.addEventListener('click', () => {
    useViewFinderStore.getState().toggleSavedSpot(vp)
    const saved = isSaved(vp)
    saveButton.textContent = saveLabel(saved)
    saveButton.setAttribute('aria-pressed', String(saved))
  })
  // Picking an app closes the chooser again.
  const openIn = popupEl.querySelector<HTMLDetailsElement>(`.${OPEN_IN_CLASS}`)
  openIn?.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => (openIn.open = false)))
  popupEl.querySelector<HTMLButtonElement>(`.${ACCESS_BUTTON_CLASS}`)?.addEventListener('click', (e) => {
    const report = (e.currentTarget as HTMLButtonElement).dataset.report
    useViewFinderStore.getState().setAccessReport(vp.id, report === 'open' || report === 'closed' ? report : null)
    popup.remove()
  })
  const conditionsEl = popupEl.querySelector(`.${CONDITIONS_CLASS}`)
  if (conditionsEl) {
    fetchConditions(vp.lat, vp.lng)
      .then((c) => (conditionsEl.innerHTML = conditionsHtml(c)))
      .catch(() => (conditionsEl.textContent = 'Weather unavailable right now'))
  }
  popupEl.querySelector(`.${REMOVE_BUTTON_CLASS}`)?.addEventListener('click', () => {
    useViewFinderStore.getState().setDroppedPin(null)
    popup.remove()
  })
  return popup
}

// Plain links, not window.open() calls, so no popup blocker gets in the way;
// the hrefs are built only from numbers and encodeURIComponent output, and
// '&' is escaped for the attribute.
function openInHtml(vp: Viewpoint): string {
  const links = buildMapsAppLinks(vp, vp.name, useViewFinderStore.getState().userLocation)
    .map(
      (l) =>
        `<a class="vf-popup__open-in-link" href="${l.href.replace(/&/g, '&amp;')}"${l.newTab ? ' target="_blank" rel="noopener noreferrer"' : ''}>${l.label}</a>`
    )
    .join('')
  return `<details class="${OPEN_IN_CLASS}"><summary class="vf-popup__open-in-maps">Open in…</summary><div class="vf-popup__open-in-menu">${links}</div></details>`
}

// Built only from numbers and fixed strings - no API text reaches the HTML.
function conditionsHtml(c: Conditions): string {
  const visibility = c.visibilityM < 1000 ? 'fog' : `${Math.round(c.visibilityM / 1000)} km visibility`
  const sunsets = c.sunsets.map((s) => `${s.label} ${describeSunset(s)}`).join(' · ')
  return (
    `<div>${Math.round(c.tempC)}°C · ${Math.round(c.cloudPct)}% cloud · ${visibility} · wind ${Math.round(c.windKmh)} km/h</div>` +
    `<div>Sunrise ${formatClock(c.sunrise)} · sunset ${formatClock(c.sunset)}</div>` +
    `<div>Golden hour from ${formatClock(c.sunset, -60)}</div>` +
    `<div>Sunsets: ${sunsets}</div>`
  )
}

const RESTRICTED_NOTE = {
  private_land: 'On private land or farmland - you may need permission.',
  gated: 'The roads near here are behind a locked or private gate.',
  reported: 'You marked this as no access.'
} as const

// Why a spot is (or isn't) flagged, plus the user's way to correct it.
function accessHtml(vp: Viewpoint): string {
  if (vp.category === 'dropped_pin') return ''
  const report = useViewFinderStore.getState().accessReports[vp.id]
  const [note, action, label] =
    report === 'open'
      ? ['You marked this as accessible.', 'undo', 'Undo']
      : report === 'closed'
        ? [RESTRICTED_NOTE.reported, 'undo', 'Undo']
        : vp.restricted
          ? [RESTRICTED_NOTE[vp.restricted], 'open', "It's accessible"]
          : ['', 'closed', 'Report no access']
  return `<div class="vf-popup__access">${note ? `<span class="vf-popup__note">${note}</span> ` : ''}<button type="button" class="${ACCESS_BUTTON_CLASS}" data-report="${action}">${label}</button></div>`
}

const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest']
export const compassName = (deg: number): string => COMPASS[Math.round(deg / 45) % 8]

function shotHtml(vp: Viewpoint): string {
  if (!vp.shot) return ''
  const s = vp.shot
  const hours = goldenHours(new Date(), vp.lat, vp.lng)
  const clock = (d: Date): string => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const light = (['morning', 'evening'] as const)
    .map((k) => hours[k] && `${k === 'morning' ? 'Morning' : 'Evening'} golden hour ${clock(hours[k].start)}: ${lightingFor(hours[k].azimuthDeg, s.bearingDeg)}`)
    .filter(Boolean)
    .map((t) => `<div>${t}</div>`)
    .join('')
  return `<div class="vf-popup__elevation">Face ${compassName(s.bearingDeg)} (${Math.round(s.bearingDeg)}°) toward ${escapeHtml(s.subjectName)} · ${Math.round(s.visibleFraction * 100)}% in view, about ${s.subjectPixels.toLocaleString()} px tall</div><div class="vf-popup__note">${light}</div>`
}

function buildPopupHtml(vp: Viewpoint, saved: boolean): string {
  const dropped = vp.category === 'dropped_pin'
  const elevationLine =
    vp.elevationMeters != null ? `<div class="vf-popup__elevation">${Math.round(vp.elevationMeters)} m</div>` : ''
  const estimateNote =
    vp.category === 'computed_peak'
      ? '<div class="vf-popup__note">Estimated from elevation data, not confirmed on OpenStreetMap.</div>'
      : ''
  return `<div class="vf-popup__title">${vp.name ? escapeHtml(vp.name) : CATEGORY_LABEL[vp.category]}</div><div class="vf-popup__category">${dropped ? formatCoordinates(vp) : CATEGORY_LABEL[vp.category]}</div>${elevationLine}${shotHtml(vp)}${estimateNote}${accessHtml(vp)}<div class="${CONDITIONS_CLASS}" aria-live="polite">Checking conditions…</div><div class="vf-popup__actions"><button type="button" class="${DIRECTIONS_BUTTON_CLASS}">Directions</button>${openInHtml(vp)}<button type="button" class="${SAVE_BUTTON_CLASS}" aria-pressed="${saved}">${saveLabel(saved)}</button>${dropped ? `<button type="button" class="${REMOVE_BUTTON_CLASS}">Remove</button>` : ''}</div>`
}

export function ViewpointLayer(): null {
  const map = useViewFinderStore((s) => s.map)
  const viewpoints = useWithAccessReports(useViewFinderStore((s) => s.viewpoints))
  const theme = useViewFinderStore((s) => s.theme)
  const showPrivateLand = useViewFinderStore((s) => s.showPrivateLand)
  const droppedPin = useViewFinderStore((s) => s.droppedPin)
  const droppedPinRef = useRef(droppedPin)
  droppedPinRef.current = droppedPin
  const droppedPopupRef = useRef<Popup | null>(null)
  // The click/hover listeners below are registered once (inside the
  // layer-creation branch, which only runs the first time) rather than
  // re-subscribed on every viewpoints change - they read the *current*
  // list through this ref instead, the same pattern useViewpoints.ts uses
  // for its own map reference.
  const viewpointsRef = useRef<Viewpoint[]>(viewpoints)
  viewpointsRef.current = viewpoints

  useEffect(() => {
    if (!map) return

    // Private/gated spots only show while the Private land toggle is on.
    const shown = showPrivateLand ? viewpoints : viewpoints.filter((vp) => !vp.restricted)
    const data = toFeatureCollection(droppedPin ? [...shown, droppedPin] : shown)

    const addLayer = (): void => {
      if (map.getSource(SOURCE_ID)) return

      const colors = CATEGORY_COLORS[useViewFinderStore.getState().theme]
      for (const category of Object.keys(colors) as ViewpointCategory[]) {
        const id = iconIdFor(category)
        if (!map.hasImage(id)) map.addImage(id, buildPinIcon(colors[category], PIN_PIXEL_RATIO), { pixelRatio: PIN_PIXEL_RATIO })
      }

      map.addSource(SOURCE_ID, { type: 'geojson', data })
      map.addLayer({
        id: LAYER_ID,
        type: 'symbol',
        source: SOURCE_ID,
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-anchor': 'bottom',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
          // No hover-grow effect: MapLibre 6.x rejects `feature-state`
          // expressions on layout properties (icon-size is layout-only,
          // with no paint equivalent) - map.addLayer() throws synchronously
          // if this is attempted, which silently kills pin rendering for
          // the rest of the session (the source gets created, the layer
          // never does, and every later update just calls source.setData()
          // on a layer-less source). Cursor-change on hover (below) is
          // sufficient affordance without touching a restricted property.
        },
        paint: {
          // Faded for private/gated spots; 0.88 matches the old
          // .vf-pin--estimated for computed (not OSM-tagged) peaks.
          'icon-opacity': ['case', ['get', 'restricted'], 0.5, ['get', 'estimated'], 0.88, 1]
        }
      })

      registerDropPin()

      map.on('mousemove', LAYER_ID, () => {
        map.getCanvas().style.cursor = 'pointer'
      })
      map.on('mouseleave', LAYER_ID, () => {
        map.getCanvas().style.cursor = ''
      })

      map.on('click', LAYER_ID, (e: MapLayerMouseEvent) => {
        const id = e.features?.[0]?.properties?.id as string | undefined
        const dropped = droppedPinRef.current
        const vp = id == null ? undefined : (dropped?.id === id ? dropped : viewpointsRef.current.find((v) => v.id === id))
        if (!vp) return

        e.originalEvent.stopPropagation()
        droppedPopupRef.current?.remove()
        if (vp.shot) useViewFinderStore.getState().setFocusedShotId(vp.id)
        openSpotPopup(map, vp)
      })
    }

    // Dropping a pin: press and hold anywhere that isn't a spot pin, with a
    // mouse or a finger. A plain click/tap is left alone - it's how you open
    // pins and dismiss cards - and dragging the map cancels the hold.
    const registerDropPin = (): void => {
      let lastTouchAt = 0
      // The click that ends a hold shouldn't also dismiss the card it opened.
      let suppressClick = false
      let pressTimer: ReturnType<typeof setTimeout> | undefined
      let pressStart: { x: number; y: number } | null = null
      const onSpotPin = (point: { x: number; y: number }): boolean =>
        map.queryRenderedFeatures([point.x, point.y], { layers: [LAYER_ID] }).length > 0
      const cancelPress = (): void => {
        clearTimeout(pressTimer)
        pressStart = null
      }
      const startPress = (e: MapMouseEvent | MapTouchEvent): void => {
        cancelPress()
        suppressClick = false
        const start = e.point
        const { lat, lng } = e.lngLat
        pressStart = start
        pressTimer = setTimeout(() => {
          pressStart = null
          if (onSpotPin(start)) return
          suppressClick = true
          useViewFinderStore.getState().dropPin(lat, lng)
        }, LONG_PRESS_MS)
      }
      const onMove = (e: MapMouseEvent | MapTouchEvent): void => {
        if (!pressStart) return
        const moved = Math.hypot(e.point.x - pressStart.x, e.point.y - pressStart.y)
        if (moved > LONG_PRESS_SLOP_PX || ('points' in e && e.points.length !== 1)) cancelPress()
      }

      map.on('touchstart', (e: MapTouchEvent) => {
        lastTouchAt = Date.now()
        if (e.points.length === 1) startPress(e)
        else cancelPress()
      })
      // Browsers also fire mouse events after a touch - ignore those.
      map.on('mousedown', (e: MapMouseEvent) => {
        if (e.originalEvent.button === 0 && Date.now() - lastTouchAt > TOUCH_CLICK_WINDOW_MS) startPress(e)
      })
      map.on('touchmove', onMove)
      map.on('mousemove', onMove)
      map.on('touchend', cancelPress)
      map.on('touchcancel', cancelPress)
      map.on('mouseup', cancelPress)
      map.on('movestart', cancelPress)

      map.on('click', (e) => {
        if (onSpotPin(e.point)) return
        if (suppressClick) suppressClick = false
        else droppedPopupRef.current?.remove()
      })
    }

    const updateData = (): void => {
      const source = map.getSource(SOURCE_ID) as GeoJSONSource | undefined
      if (source) source.setData(data)
      else addLayer()
    }

    // No isStyleLoaded()/once('load') guard needed - `map` from the store
    // is only ever set once the style has genuinely finished loading (see
    // MapView.tsx's markMapReady), so it's always safe to touch sources/
    // layers immediately. That guard used to be exactly the bug behind
    // "the pins don't load sometimes": isStyleLoaded() also reflects
    // whether the *currently visible* tiles have finished loading, so it
    // routinely goes false again during an ordinary pan long after the
    // map's one-time 'load' event already fired - and since this effect
    // re-runs on every single pan/fetch, it was the layer most likely to
    // have a data update land in exactly that window, falling back to a
    // map.once('load', ...) listener that (load being one-time) then
    // never fires: the fetch succeeds and the store gets the data (which
    // is what the sidebar list reads from, so it stayed correct) but the
    // map layer itself silently never gets created or updated.
    updateData()
  }, [map, viewpoints, droppedPin, showPrivateLand])

  useEffect(() => {
    droppedPopupRef.current?.remove()
    droppedPopupRef.current = null
    if (map && droppedPin) droppedPopupRef.current = openSpotPopup(map, droppedPin, false)
  }, [map, droppedPin])

  // Repaints the existing pin images in place when the theme changes -
  // same size, so updateImage works and the layer itself is untouched.
  useEffect(() => {
    if (!map) return
    const colors = CATEGORY_COLORS[theme]
    for (const category of Object.keys(colors) as ViewpointCategory[]) {
      const id = iconIdFor(category)
      if (map.hasImage(id)) map.updateImage(id, buildPinIcon(colors[category], PIN_PIXEL_RATIO))
    }
  }, [map, theme])

  useEffect(() => {
    if (!map) return
    return () => {
      if (map.getLayer(LAYER_ID)) map.removeLayer(LAYER_ID)
      if (map.getSource(SOURCE_ID)) map.removeSource(SOURCE_ID)
    }
  }, [map])

  return null
}
