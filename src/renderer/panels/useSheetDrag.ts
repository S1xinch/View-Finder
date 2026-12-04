import { useEffect, useRef } from 'react'

// Under this much movement a release is a tap, not a swipe (a real finger
// never lands pointerup on the exact pointerdown pixel).
const TAP_THRESHOLD_PX = 8

// A release moving at least this fast commits in the direction of travel
// regardless of how far it actually got. Lowered from 0.35 to 0.25 for
// more responsive close gestures - easier to flick the sheet closed even
// with smaller finger movements.
const FLICK_VELOCITY_PX_PER_MS = 0.25

// A click landing within this long after a real pointer sequence ended on
// the sheet is treated as part of that same gesture, not a fresh one -
// see pointerHandledAtRef in useSheetDrag for why a plain one-shot flag
// isn't enough (a <label>'s native click-forwarding to its checkbox fires
// a second click for one physical tap).
const CLICK_FROM_POINTER_WINDOW_MS = 500

// Kept a little longer than the CSS transform transition (see .sidebar in
// global.css) so the inline transform is only dropped once the snap has
// finished playing out.
const SNAP_SETTLE_MS = 520

// How tall the sheet is when collapsed. Declared in CSS as --vf-sheet-peek
// (which is what the collapsed rule sets max-height to) and read back here
// so the drag maths and the resting position can't drift apart. Measured
// from the real layout on mount - see the layout effect in Sidebar.
function peekHeightOf(el: HTMLElement): number {
  const parsed = Number.parseFloat(getComputedStyle(el).getPropertyValue('--vf-sheet-peek'))
  return Number.isFinite(parsed) ? parsed : 132
}

// Mirrors `max-height: min(65dvh, 65vh)` on the mobile sheet in
// global.css - the drag needs the cap as a number, and a CSS min() in a
// custom property can't be read back resolved.
const SHEET_MAX_VIEWPORT_FRACTION = 0.65

// Drags the ONE sheet between its two resting heights, rather than
// swapping between two separate elements or sliding it off-screen.
// Collapsed is the exact same sheet, just shorter - its bottom edge stays
// anchored in place (see .sidebar's `bottom` in global.css) so it reads
// as a small rounded card floating just above the screen edge, and
// dragging up grows it back toward full height. That's what makes it
// feel continuous instead of popping between two different things, and
// (unlike translating it downward off-screen) it's never actually
// off-screen or square-cornered at rest.
//
// The sheet's height is mutated directly rather than through React
// state: a re-render per pointermove would be both wasted work and a
// frame behind the finger. CSS owns the resting heights and the snap
// transition (see .sidebar / .sidebar--hidden in global.css); this
// disables that transition for the duration of the drag so the sheet
// tracks 1:1, then restores it and sets the destination so the snap
// animates. The inline height is dropped a beat later (SNAP_SETTLE_MS)
// once React has applied the matching class, so handing control back to
// the stylesheet is invisible instead of a jump.
//
// setPointerCapture keeps pointerup coming to this element even if the
// finger drifts off it mid-drag. onClick remains only for keyboard
// activation (Enter/Space fires a click with no pointer sequence at all);
// pointerHandledAtRef stops a real gesture's trailing click(s) - plural,
// see its own comment - from double-toggling.
// Finger movement past this, while the scroll container is already at
// scrollTop 0, hands the gesture off from "tried to scroll further up,
// there's nothing there" to "closing the sheet". Reduced to 8px for faster
// responsiveness to close gestures - users can still scroll normally since
// this only triggers when scroll is already at top AND they keep pulling.
const OVERSCROLL_START_PX = 8

// Real controls inside the sheet - never a drag surface, never a
// sheet-toggle click.
const INTERACTIVE_SELECTOR = 'input, button, a, textarea, select, summary, label'

// Momentum for the manually-driven list scroll (see scrollHandlers) - the
// browser's own inertia is gone once it no longer owns the scrolling, so a
// flick has to be continued here. Friction matches iOS's normal
// deceleration rate (0.998 per ms); only the last ~100ms of movement
// counts, so a finger that stops before lifting doesn't fling.
const MOMENTUM_FRICTION_PER_MS = 0.998
const MOMENTUM_SAMPLE_WINDOW_MS = 100
const MOMENTUM_START_PX_PER_MS = 0.2
const MOMENTUM_STOP_PX_PER_MS = 0.02
const MOMENTUM_MAX_PX_PER_MS = 8

export function useSheetDrag(
  sheetRef: React.RefObject<HTMLElement | null>,
  scrollRef: React.RefObject<HTMLElement | null>,
  open: boolean,
  setOpen: (open: boolean) => void
): {
  zoneHandlers: {
    onPointerDown: (e: React.PointerEvent) => void
    onPointerMove: (e: React.PointerEvent) => void
    onPointerUp: (e: React.PointerEvent) => void
    onPointerCancel: (e: React.PointerEvent) => void
    onClick: (e: React.MouseEvent) => void
  }
  scrollHandlers: {
    onPointerDown: (e: React.PointerEvent) => void
    onPointerMove: (e: React.PointerEvent) => void
    onPointerUp: (e: React.PointerEvent) => void
    onPointerCancel: (e: React.PointerEvent) => void
    onClickCapture: (e: React.MouseEvent) => void
  }
} {
  // A timestamp, not a one-shot boolean: clicking a <label> (the filter
  // chips) makes the browser fire a SECOND click, forwarded to the
  // checkbox it wraps, for one physical tap. A boolean flag that resets
  // itself the first time onClick sees it correctly swallows that first
  // click but then leaves the forwarded second one unguarded, so it fell
  // through to setOpen() and closed the sheet on every filter-chip tap.
  // Comparing timestamps instead means every click within the window
  // after a real pointer sequence is swallowed, not just the first.
  const pointerHandledAtRef = useRef(0)
  const startYRef = useRef<number | null>(null)
  const startTimeRef = useRef(0)
  // scrollTop at the moment the current touch began on the list. Repeated
  // attempts to fix this by reacting to the *browser's own* scrollTop
  // (waiting for it to settle at 0, then measuring a pull from there) kept
  // failing in different ways - the real problem was relying on native
  // touch-scrolling at all. A genuinely long list is exactly the case
  // where the browser's own compositor claims a touch as its own native
  // scroll gesture before this handler ever gets a say (confirmed via a
  // debug overlay on a real device: touching blank space fired an
  // immediate pointercancel; touching a real button/link didn't, because
  // interactive elements get their own brief tap-vs-scroll grace delay
  // from the browser that plain content doesn't). scrollHandlers now
  // drives scrollTop itself from this baseline instead of trusting native
  // scrolling to do it - see onPointerMove - so there's no native gesture
  // left to race against in the first place.
  const startScrollTopRef = useRef(0)
  const baseHeightRef = useRef(0)
  const peekHeightRef = useRef(0)
  const openHeightRef = useRef(0)
  const settleTimerRef = useRef<ReturnType<typeof setTimeout>>()
  // Which element actually owns the in-progress gesture (zone or scroll
  // container) - only that one's pointerup/pointermove should act on it,
  // since both handler sets can see events bubbling through the sheet.
  const activeSourceRef = useRef<'zone' | 'scroll' | null>(null)
  const moveSamplesRef = useRef<{ y: number; t: number }[]>([])
  const momentumFrameRef = useRef<number | null>(null)
  // A tap that stops a gliding list shouldn't also activate the row under
  // the finger - same as native scrolling.
  const suppressClickRef = useRef(false)

  const stopMomentum = (): boolean => {
    if (momentumFrameRef.current == null) return false
    cancelAnimationFrame(momentumFrameRef.current)
    momentumFrameRef.current = null
    return true
  }

  const startMomentum = (scrollEl: HTMLElement, initialVelocity: number): void => {
    let velocity = Math.max(-MOMENTUM_MAX_PX_PER_MS, Math.min(MOMENTUM_MAX_PX_PER_MS, initialVelocity))
    let last = performance.now()
    const step = (now: number): void => {
      const dt = Math.max(0, now - last)
      last = now
      velocity *= Math.pow(MOMENTUM_FRICTION_PER_MS, dt)
      const max = scrollEl.scrollHeight - scrollEl.clientHeight
      const next = Math.min(Math.max(scrollEl.scrollTop + velocity * dt, 0), max)
      scrollEl.scrollTop = next
      if (Math.abs(velocity) < MOMENTUM_STOP_PX_PER_MS || next <= 0 || next >= max) {
        momentumFrameRef.current = null
        return
      }
      momentumFrameRef.current = requestAnimationFrame(step)
    }
    momentumFrameRef.current = requestAnimationFrame(step)
  }

  useEffect(
    () => () => {
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current)
      if (momentumFrameRef.current != null) cancelAnimationFrame(momentumFrameRef.current)
    },
    []
  )

  const beginDrag = (clientY: number, timeStamp: number): void => {
    const el = sheetRef.current
    if (!el) return
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current)
    peekHeightRef.current = peekHeightOf(el)
    // While open, the sheet is already rendered at its real resting height -
    // measure it directly rather than re-deriving it from window.innerHeight.
    // The two can disagree on a real phone (dvh tracks the *current* visible
    // viewport as the browser chrome shows/hides; window.innerHeight doesn't
    // always move with it the same way), which made a drag that let go
    // without closing snap the sheet to a taller height than it was already
    // showing - only the collapsed case still needs the formula estimate,
    // since the open height isn't actually rendered anywhere to measure yet.
    openHeightRef.current = open ? el.getBoundingClientRect().height : window.innerHeight * SHEET_MAX_VIEWPORT_FRACTION
    baseHeightRef.current = open ? openHeightRef.current : peekHeightRef.current
    startYRef.current = clientY
    startTimeRef.current = timeStamp
    el.style.transition = 'none'
  }

  const updateDrag = (clientY: number): void => {
    const el = sheetRef.current
    if (!el || startYRef.current == null) return
    // Finger moving up (negative delta) should grow the sheet.
    const next = baseHeightRef.current - (clientY - startYRef.current)
    el.style.height = `${Math.min(Math.max(next, peekHeightRef.current), openHeightRef.current)}px`
  }

  const endDrag = (clientY: number, timeStamp: number): void => {
    const el = sheetRef.current
    const startY = startYRef.current
    const source = activeSourceRef.current
    startYRef.current = null
    activeSourceRef.current = null
    pointerHandledAtRef.current = timeStamp
    if (!el || startY == null) return

    const delta = clientY - startY
    const velocity = delta / Math.max(1, timeStamp - startTimeRef.current)
    const span = openHeightRef.current - peekHeightRef.current
    let toOpen: boolean
    if (source === 'zone' && Math.abs(delta) < TAP_THRESHOLD_PX) {
      // Only the zone (grabber/header) can start a "drag" on a plain tap
      // with zero movement - it begins tracking on pointerdown regardless,
      // so this fallback is what makes a tap there still toggle. The
      // scroll handoff never starts from a stationary touch: reaching it
      // already required a real overscroll past OVERSCROLL_START_PX before
      // rebasing the start point here, so a small delta right after that
      // handoff is a real (if short) pull, not a fresh tap - reading it as
      // one made letting go right after the handoff silently close the
      // sheet on what was meant to be an ordinary scroll attempt.
      toOpen = !open
    } else if (Math.abs(velocity) >= FLICK_VELOCITY_PX_PER_MS) {
      // Flicked - go where it was thrown, however far it actually got.
      toOpen = velocity < 0
    } else {
      // Dragged and let go: settle to whichever resting height the sheet
      // ended up nearest.
      toOpen = baseHeightRef.current - delta > peekHeightRef.current + span / 2
    }

    el.style.transition = ''
    // Thrown open: the momentum earns a slight overshoot. Everything else
    // settles with the critically damped default (see --vf-ease-spring).
    if (toOpen && velocity <= -FLICK_VELOCITY_PX_PER_MS) {
      el.style.setProperty('--vf-sheet-ease', 'var(--vf-ease-spring-bounce)')
      el.style.setProperty('--vf-sheet-dur', 'var(--vf-dur-bounce)')
    }
    el.style.height = `${toOpen ? openHeightRef.current : peekHeightRef.current}px`
    settleTimerRef.current = setTimeout(() => {
      const sheet = sheetRef.current
      if (!sheet) return
      sheet.style.height = ''
      sheet.style.removeProperty('--vf-sheet-ease')
      sheet.style.removeProperty('--vf-sheet-dur')
    }, SNAP_SETTLE_MS)
    if (toOpen !== open) setOpen(toOpen)
  }

  // A real touchscreen doesn't always deliver a matching pointerup for a
  // captured pointer - the OS/browser can cancel the sequence outright
  // (an edge-swipe-back gesture, a multi-touch conflict, the browser's own
  // scroll-vs-gesture arbitration). Without this, a cancelled drag left
  // activeSourceRef/startYRef pointing at that dead gesture forever, so
  // the *next* touch - often just an ordinary attempt to scroll the list -
  // inherited stale drag state and got misread as a continuation of it,
  // snapping the sheet to some unrelated height out of nowhere. Unlike
  // endDrag this never commits to open/closed: a cancelled gesture carries
  // no real intent, so it just abandons the drag and lets the current
  // resting state's own CSS transition put the sheet back where it was.
  const cancelDrag = (timeStamp: number): void => {
    const el = sheetRef.current
    // pointercancel isn't only "the OS interrupted an actual drag" - most
    // touch browsers (Chrome on Android especially) also fire it as their
    // normal way of handing a touch off to native scrolling, which means
    // it fires on most ordinary scroll gestures too, not just interrupted
    // ones. Resetting the sheet's inline height/transition unconditionally
    // here meant every plain scroll of the list did that reset as a side
    // effect, fighting whatever the CSS transition was doing at that exact
    // moment and reading as scrolling that won't run smoothly. Only touch
    // the sheet's own style when a drag we actually started is what's
    // being cancelled - a stray cancel from ordinary scrolling, which
    // never touched activeSourceRef, has nothing on the sheet to undo.
    const wasDragging = activeSourceRef.current !== null
    startYRef.current = null
    activeSourceRef.current = null
    pointerHandledAtRef.current = timeStamp
    if (!el || !wasDragging) return
    el.style.transition = ''
    el.style.height = ''
  }

  return {
    // The grabber + header row (logo, empty space - real controls like
    // the collapse button are excluded) are a drag surface at all times,
    // open or collapsed - same for the footer (GitHub/download/
    // troubleshooting links) at the bottom of the open sheet, which sits
    // outside .sidebar__scroll (see its own comment) and so isn't covered
    // by scrollHandlers' overscroll-to-close either. Without this, the
    // footer was a dead zone once open: not the always-on zone (header/
    // grabber only) and not part of the scrollable content, so a
    // close-drag starting there did nothing at all - the sheet only
    // responded to a swipe started at the top, never lower down. This is
    // the "always works" zone; scrollHandlers below covers the rest of
    // the open sheet via overscroll instead.
    zoneHandlers: {
      onPointerDown: (e) => {
        const target = e.target as HTMLElement
        if (target.closest(INTERACTIVE_SELECTOR)) return
        const onDragZone = target.closest('.sidebar__grabber, .sidebar__header, .sidebar__footer') != null
        if (!onDragZone && open) return
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          /* not a real pointer session (e.g. a test) - ignore */
        }
        activeSourceRef.current = 'zone'
        beginDrag(e.clientY, e.timeStamp)
      },
      onPointerMove: (e) => {
        if (activeSourceRef.current !== 'zone') return
        updateDrag(e.clientY)
      },
      onPointerUp: (e) => {
        // Recorded unconditionally, even when this gesture never became a
        // real drag (e.g. a plain click on a button elsewhere in the
        // sheet) - the click event that always follows a pointerup would
        // otherwise see a stale timestamp from whenever the *last* real
        // drag ended and incorrectly toggle the sheet again on every
        // ordinary click, not just ones this handler actually acted on.
        pointerHandledAtRef.current = e.timeStamp
        if (activeSourceRef.current !== 'zone') return
        try {
          e.currentTarget.releasePointerCapture(e.pointerId)
        } catch {
          /* already released, or never really captured - ignore */
        }
        endDrag(e.clientY, e.timeStamp)
      },
      onPointerCancel: (e) => cancelDrag(e.timeStamp),
      onClick: (e) => {
        if (e.timeStamp - pointerHandledAtRef.current < CLICK_FROM_POINTER_WINDOW_MS) return
        // A keyboard/screen-reader activation of a real control inside the
        // sheet bubbles a pointer-less click up here too - that's the
        // control's click, not a request to toggle the sheet.
        if ((e.target as HTMLElement).closest(INTERACTIVE_SELECTOR)) return
        setOpen(!open)
      }
    },
    // Real "pull down past the top of the list to close" behavior, the
    // way Apple/Google Maps' own sheet works: while there's still content
    // above to scroll back to (scrollTop > 0), a downward drag just
    // scrolls normally, untouched. Only once the container is already
    // pinned to its top AND the user keeps pulling down past
    // OVERSCROLL_START_PX does the gesture hand off to closing the sheet -
    // at that exact point (not from the original touch-down position),
    // so the handoff has no visible jump.
    scrollHandlers: {
      onPointerDown: (e) => {
        // Unlike zoneHandlers, this never captures the pointer or starts a
        // drag here - it only records where the touch began, so a real row
        // button/link tap underneath is never disturbed either way. Most of
        // the visible list *is* buttons (each row is one), so excluding
        // them here (as zoneHandlers correctly does, to avoid breaking
        // their tap) meant a pull-to-close gesture that began on a row -
        // the overwhelmingly common case - never even started tracking,
        // and so could never hand off to closing no matter how far it was
        // pulled. Whether this becomes a real drag is still decided later,
        // in onPointerMove, purely from actual movement + scrollTop.
        if (!open) return
        suppressClickRef.current = stopMomentum()
        moveSamplesRef.current = []
        // A slider/checkbox owns its own drag - otherwise any vertical drift
        // while sliding gets read as scroll/close-drag movement.
        if ((e.target as HTMLElement).closest('input, select, textarea')) {
          startYRef.current = null
          return
        }
        startYRef.current = e.clientY
        startTimeRef.current = e.timeStamp
        activeSourceRef.current = null
        startScrollTopRef.current = scrollRef.current ? scrollRef.current.scrollTop : 0
      },
      // touch-action: none on .sidebar__scroll (mobile - see global.css)
      // means the browser never touches this element's scrolling at all
      // on touch, so this drives scrollTop itself from the fixed
      // pointerdown baseline instead of reading back whatever the browser
      // decided: dragging within bounds scrolls the list exactly like
      // native scrolling would, and the exact instant the drag would pull
      // scrollTop negative, that excess becomes the close-drag distance
      // instead - one continuous calculation, not two mechanisms handing
      // off to each other. This is also what a scroll-to-top-mid-gesture
      // needs (see startScrollTopRef's own comment): the overscroll
      // amount is always "how far past the boundary", never "how far
      // the finger has moved in total", so it's naturally zero at the
      // exact moment the top is reached regardless of how far the list
      // had to scroll to get there.
      onPointerMove: (e) => {
        const scrollEl = scrollRef.current
        if (!scrollEl || startYRef.current == null) return
        if (activeSourceRef.current === 'scroll') {
          e.preventDefault()
          updateDrag(e.clientY)
          return
        }
        if (activeSourceRef.current !== null) return
        e.preventDefault()
        const samples = moveSamplesRef.current
        samples.push({ y: e.clientY, t: e.timeStamp })
        while (samples.length > 2 && e.timeStamp - samples[0].t > MOMENTUM_SAMPLE_WINDOW_MS) samples.shift()
        const dy = e.clientY - startYRef.current
        const desiredScrollTop = startScrollTopRef.current - dy
        if (desiredScrollTop > 0) {
          scrollEl.scrollTop = desiredScrollTop
          return
        }
        scrollEl.scrollTop = 0
        const overscrolled = -desiredScrollTop
        if (overscrolled > OVERSCROLL_START_PX) {
          try {
            e.currentTarget.setPointerCapture(e.pointerId)
          } catch {
            /* not a real pointer session (e.g. a test) - ignore */
          }
          activeSourceRef.current = 'scroll'
          beginDrag(e.clientY, e.timeStamp)
        }
      },
      onPointerUp: (e) => {
        // Same unconditional record as zoneHandlers.onPointerUp (and this
        // event bubbles up to that handler too, which would otherwise be
        // the only one to set it) - belt and suspenders so this stays
        // correct even if that changes later.
        pointerHandledAtRef.current = e.timeStamp
        if (activeSourceRef.current !== 'scroll') {
          const wasScrolling = startYRef.current != null
          startYRef.current = null
          const scrollEl = scrollRef.current
          if (!wasScrolling || !scrollEl || e.pointerType !== 'touch') return
          const recent = moveSamplesRef.current.filter((s) => e.timeStamp - s.t <= MOMENTUM_SAMPLE_WINDOW_MS)
          moveSamplesRef.current = []
          if (recent.length < 2) return
          const first = recent[0]
          const last = recent[recent.length - 1]
          const velocity = (first.y - last.y) / Math.max(1, last.t - first.t)
          if (Math.abs(velocity) >= MOMENTUM_START_PX_PER_MS) startMomentum(scrollEl, velocity)
          return
        }
        try {
          e.currentTarget.releasePointerCapture(e.pointerId)
        } catch {
          /* already released, or never really captured - ignore */
        }
        endDrag(e.clientY, e.timeStamp)
      },
      onPointerCancel: (e) => cancelDrag(e.timeStamp),
      onClickCapture: (e) => {
        if (!suppressClickRef.current) return
        suppressClickRef.current = false
        e.preventDefault()
        e.stopPropagation()
      }
    }
  }
}
