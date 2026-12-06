// Android TV / D-pad focus layer.
//
// The native side (MainActivity.dispatchKeyEvent -> TvKeyRouter) consumes the
// remote's direction and confirm keys while the WebView owns the screen, and
// forwards them here. This module owns the focus model: it picks the nearest
// focusable element in the pressed direction, moves DOM focus to it and keeps a
// visible focus ring on it.
//
// It is intentionally inert outside TV mode: Windows, macOS and the phone
// Android client never set window.jmpInfo.tv, so nothing below runs there.
// Home gallery selection needs no extra wiring: native/homeGallery.js already
// listens for `focusin` on .tg-cover/.tg-library and updates its own selection.
window.TigerestTvNav = (() => {
    const FOCUS_CLASS = 'tgs-tv-focus';
    // A neighbour that is not aligned with the current element must be clearly
    // closer than an aligned one (row/column ends must not jump diagonally).
    const PERPENDICULAR_PENALTY = 2;
    // Two elements only count as sharing a row/column when they overlap enough to
    // look like the same lane. Poster grids lay cards out edge to edge, so a 1px
    // overlap is normal between *neighbours*; treating that as aligned made three
    // columns qualify for one down press and the tie went to the leftmost card -
    // measured, pressing down walked 198px left on every press.
    const ALIGN_OVERLAP_RATIO = 0.5;
    // When nothing lines up with the pressed direction, a candidate may still be
    // reached if it sits no further off-axis than the focused element's own
    // perpendicular size (never less than this floor, so small controls stay usable).
    const PERPENDICULAR_LIMIT_MIN = 120;
    const REPEAT_GUARD_MS = 40;
    const RESEED_DEBOUNCE_MS = 150;
    const RESEED_SETTLE_MS = 420;
    // A route change re-renders the single-page app; ignore extra back presses while
    // it settles so one impatient tap cannot walk back several pages.
    const BACK_GUARD_MS = 400;
    // How long after a route change the focus may still be promoted off header
    // chrome, in case the page's real content renders late.
    const ROUTE_SETTLE_MS = 1200;

    // A poster card is ONE stop for the remote, however many controls Emby wires
    // inside it. Measured on a library route: 41 cards produced 469 focusable
    // elements - 331 of them inside cards, 8.1 per card (the select checkbox, four
    // overlay buttons, the year button, the title button...) - so reaching the next
    // row cost a press per internal control. Cards, list rows and our covers are
    // therefore focus *units*: everything inside one resolves to it.
    const CONTAINER_UNITS = '.card, .listItem, .tg-cover, .tg-library';
    // Standalone controls outside a container unit stay their own unit, which is what
    // the header, tabs, dialogs and the injected settings page need.
    //
    // The list used to end with a bare `[tabindex]:not([tabindex="-1"])`, and that is
    // what let the remote select bare text: measured on the item route, the candidate
    // list held `A.button-link` at 72x24 ("Tokyo MX"), 32x24 ("动画"), 35x25 ("更多") and
    // four 22px-tall genre tags. Emby puts `tabindex="0"` on its focus containers and on
    // those inline links, so the generic match has to go; a control is now something
    // with a control tag, a button/link/tab role, or one of our own classes.
    const STANDALONE_UNITS = [
        'button',
        'a[href]',
        'input',
        'select',
        'textarea',
        '[role="button"]',
        '[role="link"]',
        '[role="tab"]',
        '[role="menuitem"]',
        '[role="option"]',
        '.emby-button',
        '.headerButton',
        '.headerUserButton',
        '.emby-tab-button',
        '.tgs-action'
    ].join(', ');
    const FOCUSABLE_SELECTOR = CONTAINER_UNITS + ', ' + STANDALONE_UNITS;

    // Controls that are targets whatever their size (the tab strip is only ~31px tall,
    // so a size floor alone would make the whole tab row unreachable).
    const KNOWN_CONTROLS = 'button, input, select, textarea, .emby-button, .headerButton, .headerUserButton, .emby-tab-button, .tgs-action';
    // Emby's inline text "buttons": studio and genre links, and the overview's 更多.
    const INLINE_TEXT_CONTROLS = '.button-link, .btnReadMore';
    // A target the viewer is expected to hit with a remote is at least this big
    // (measured: the accepted stops are 47-410px wide and 31px+ tall; the text links
    // that caused the complaint are 22-25px tall).
    const MIN_TARGET_PX = 28;

    // Emby's multi-select turns each card's checkbox into the thing the viewer drives.
    const selectionMode = () =>
        !!document.querySelector?.('.selectionCommandsPanel:not(.hide)') ||
        !!document.documentElement?.classList?.contains('withMultiSelect');

    /**
     * The stop a given element belongs to. Inside a card-like container the container
     * is the stop; otherwise the outermost standalone control that covers the element
     * (so a button wrapping a span is one stop, not two).
     */
    const focusUnit = element => {
        if (!element || typeof element.closest !== 'function')
            return null;
        const container = element.closest(CONTAINER_UNITS);
        if (container)
            return (selectionMode() && container.querySelector?.('.chkItemSelect')) || container;
        let node = element;
        let unit = null;
        for (let depth = 0; node && depth < 12; depth++, node = node.parentElement) {
            if (typeof node.matches === 'function' && node.matches(STANDALONE_UNITS))
                unit = node;
        }
        return unit || element;
    };

    // Preferred first focus per page shape, so a freshly opened page starts on
    // the obvious control instead of the first element in document order. Header
    // chrome comes last: the page's own content is what the viewer came for, and
    // the injected update/settings buttons must not take the first focus.
    const SEED_SELECTORS = [
        '.view-item-item .mainDetailButtons .btnResume',
        '.view-item-item .mainDetailButtons .btnPlay',
        '.tg-cover[data-resume]',
        '.tg-cover.is-selected:not([data-tv-card])',
        '.tg-cover:not([data-tv-card])',
        '.tg-library',
        '.cardBox',
        '.card',
        '.server-option',
        // Forms (login, search, settings) come before header chrome: on a login
        // page the first field is what the viewer came for.
        '.emby-input',
        'input[type="text"]',
        'input[type="password"]',
        'input[type="email"]',
        'input:not([type])',
        '.btnPlay',
        '.detailButton',
        '.tgs-action',
        '.tgs-field input',
        '.headerButton'
    ];

    const EDITABLE_TAGS = ['INPUT', 'TEXTAREA'];
    const EDITABLE_TYPES = ['text', 'search', 'url', 'email', 'password', 'number', 'tel'];
    // Elements the browser focuses on its own. Emby renders some cards as plain
    // containers: calling focus() on those silently does nothing, so they are
    // given tabindex="-1" (focusable by script, still out of the tab order).
    const NATIVELY_FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';

    let active = false;
    let suspended = false;
    let editing = false;
    let current = null;
    // False until the viewer drives the focus themselves with the remote. Until
    // then the seeder keeps promoting the focus onto the page's real content:
    // single-page apps render their form or grid after the injected bundle runs,
    // and the injected header buttons focus themselves as they mount.
    let userDriven = false;
    const savedStops = new Map();
    let restoreStop = null;
    let playingEpisode = null;
    let drawerReturn = null;
    let observedDrawer = null;
    const itemKey = e => e?.dataset?.episodeId || e?.dataset?.itemId || e?.dataset?.id;
    let anchorRect = null;
    let anchorClass = '';
    let routeSettlingUntil = 0;
    let backGuardUntil = 0;
    let lastKeyAt = 0;
    let lastKey = '';
    let inputRevision = 0;
    let reseedTimer = null;
    let settleTimer = null;
    let observer = null;
    let chromeObserver = null;

    const AXES = {
        left: { horizontal: true, forward: -1 },
        right: { horizontal: true, forward: 1 },
        up: { horizontal: false, forward: -1 },
        down: { horizontal: false, forward: 1 }
    };

    // Whether a partially hidden element still counts as `position: fixed`, which is the
    // only case where `offsetParent === null` does not mean "hidden". Cached per element
    // because it is the one place that still needs a style query.
    const fixedCache = typeof WeakMap === 'function' ? new WeakMap() : null;
    const elementIsFixed = element => {
        if (fixedCache && fixedCache.has(element))
            return fixedCache.get(element);
        let fixed = false;
        if (typeof getComputedStyle === 'function') {
            try { fixed = getComputedStyle(element).position === 'fixed'; } catch (error) { fixed = false; }
        }
        if (fixedCache)
            fixedCache.set(element, fixed);
        return fixed;
    };

    /**
     * The cheap visibility test - deliberately free of `getComputedStyle`.
     *
     * Measured on the box (library route, 336 matched elements): one `getComputedStyle`
     * per element costs ~0.2ms, i.e. 69ms for a single enumeration, while `offsetParent`
     * costs 0.012ms and `getBoundingClientRect` 0.02-0.04ms. That single style query was
     * the whole per-press stall (94ms of a 20ms frame budget), so the hot path now
     * recognises a hidden element by its `hide` class, `aria-hidden`, a null
     * `offsetParent` and a zero rect.
     */
    const elementVisible = element => {
        if (!element || typeof element.getBoundingClientRect !== 'function')
            return false;
        if (element.classList?.contains('hide'))
            return false;
        if (element.offsetParent === null && !elementIsFixed(element))
            return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    };

    /**
     * The expensive half: `visibility: hidden`, `opacity: 0`, `display: none` set by a
     * stylesheet that no class on the element reveals. Asked only about the element that
     * is actually about to take the focus - one style query per press instead of one per
     * focusable element.
     */
    const styleVisible = element => {
        if (!element || typeof getComputedStyle !== 'function')
            return !!element;
        if (typeof element.checkVisibility === 'function') {
            try {
                if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
                    return false;
            } catch (error) {
                try {
                    if (!element.checkVisibility())
                        return false;
                } catch (inner) { /* fall through to the style checks */ }
            }
        }
        try {
            const style = getComputedStyle(element);
            if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0)
                return false;
        } catch (error) { /* treat as visible */ }
        return true;
    };

    const usable = element =>
        !!element &&
        element.disabled !== true &&
        element.getAttribute?.('aria-disabled') !== 'true' &&
        element.getAttribute?.('aria-hidden') !== 'true' &&
        elementVisible(element);

    /**
     * Whether a standalone control is a real remote target.
     *
     * `includeSmall` is the safety net: a press that finds nothing at all is retried with
     * the full list, so a small control that is the only thing in its section (a lone
     * inline link on a page we have not audited) is never stranded by the size floor.
     */
    const pickable = (element, includeSmall) => {
        if (includeSmall)
            return true;
        if (typeof element.matches !== 'function')
            return true;
        try {
            // The text-link test comes first on purpose: Emby marks the studio / genre /
            // 更多 links as `.emby-button` as well as `.button-link`, so exempting known
            // controls before this let all seven of them straight back into the list
            // (re-measured on the item route after the first attempt).
            if (element.matches(INLINE_TEXT_CONTROLS))
                return false;
            if (element.matches(KNOWN_CONTROLS))
                return true;
        } catch (error) { /* fall through to the size test */ }
        const rect = rectOf(element);
        return (rect.right - rect.left) >= MIN_TARGET_PX && (rect.bottom - rect.top) >= MIN_TARGET_PX;
    };

    // Overlays the page opens itself. While one is up the remote belongs to it:
    // measured, with Emby's drawer open the focus escaped to the alpha index and
    // the poster grid behind it on the second press, so the drawer could neither be
    // controlled nor seen to be focused, and back navigated the page underneath it
    // instead of closing it.
    const OVERLAY_SELECTORS = ['.mainDrawer', '.dialogContainer', '.actionSheet', '.promptDialog'];

    const overlayElement = selector => {
        const element = document.querySelector?.(selector);
        if (!element || !usable(element))
            return null;
        // Emby keeps these mounted and hides them with a class rather than removing
        // them, so `usable` alone is not enough.
        if (element.classList?.contains('hide'))
            return null;
        const rect = rectOf(element);
        if (rect.right - rect.left <= 0 || rect.bottom - rect.top <= 0)
            return null;
        return element;
    };

    const overlayScope = () => {
        if (scopeResolved)
            return scopeCache;
        scopeResolved = true;
        // Emby's docked drawer (html.withFullDrawer) is part of the page, not an
        // overlay: treating it as one would trap the remote inside it and leave the
        // content unreachable. Only a drawer that slides over the content counts.
        const docked = document.documentElement?.classList?.contains('withFullDrawer') &&
            !document.documentElement.classList.contains('tgs-detail-menu');
        const selectors = docked
            ? ['.dialogContainer', '.actionSheet', '.promptDialog']
            : OVERLAY_SELECTORS;
        scopeCache = null;
        for (const selector of selectors) {
            const element = overlayElement(selector);
            if (element) { scopeCache = element; break; }
        }
        return scopeCache;
    };

    // Only controls *inside* the overlay count: the panel itself must never become a
    // candidate, or the focus lands on the container and no direction press can leave
    // it (the panel's own centre is not above or below any of its children).
    const inScope = element => {
        const scope = overlayScope();
        if (!scope)
            return true;
        return scope !== element && typeof scope.contains === 'function' && scope.contains(element);
    };

    // Building the candidate list costs a rectangle per focusable element And the list
    // only changes when the document does, so it is cached: a mutation marks the
    // *structure* dirty, a scroll marks the *geometry* dirty. Nothing else may throw the
    // list away.
    //
    // This distinction is the difference between a smooth and a stuttering remote.
    // Measured on the box: a full rebuild cost 94ms on the library route (336 matched
    // elements) because every press invalidated and re-enumerated everything - four to
    // five dropped frames at 50Hz. Presses that do not change the document now reuse the
    // list and cost about a millisecond.
    let candidateCache = null;
    let smallCandidateCache = null;
    let rectCache = null;
    let scopeCache = null;
    let scopeResolved = false;
    let structureDirty = true;
    let geometryDirty = true;
    let rebuildCount = 0;
    let lastRebuildMs = 0;

    const invalidateRects = () => {
        rectCache = null;
        geometryDirty = true;
    };

    const invalidateCache = () => {
        candidateCache = null;
        smallCandidateCache = null;
        rectCache = null;
        scopeCache = null;
        scopeResolved = false;
        structureDirty = true;
        geometryDirty = true;
        scrollerCacheY = new WeakMap();
        scrollerCacheX = new WeakMap();
    };

    // One remote press is one unit of work: it may walk the candidates several times
    // (move, re-anchor, overlay probe). The list is built at most once for it.
    let inPress = false;

    // Emby keeps several pages mounted at once (measured: three `.view` elements, only
    // one of them visible), so roughly half the document is off-screen furniture that
    // must not be enumerated. The set of visible view roots is computed once per build.
    const visibleViewRoots = () => {
        const roots = new Set();
        const views = document.querySelectorAll?.('.view');
        if (!views)
            return roots;
        for (const view of views) {
            if (view.classList?.contains('hide'))
                continue;
            if (typeof view.getBoundingClientRect !== 'function')
                continue;
            const rect = view.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0)
                roots.add(view);
        }
        return roots;
    };

    const buildCandidates = () => {
        const started = typeof performance !== 'undefined' && performance.now ? performance.now() : 0;
        rebuildCount++;
        const found = [];
        const all = [];
        const seen = new Set();
        rectCache = new Map();
        candidateCache = found;
        smallCandidateCache = all;
        if (typeof document.querySelectorAll !== 'function')
            return;
        const views = visibleViewRoots();
        const push = element => {
            const unit = focusUnit(element);
            if (!unit || seen.has(unit))
                return;
            seen.add(unit);
            if (!usable(unit))
                return;
            if (!inScope(unit))
                return;
            // An element that lives in a hidden page is furniture: Emby leaves the
            // whole previous route mounted while it animates the new one in.
            const owner = typeof unit.closest === 'function' ? unit.closest('.view') : null;
            if (owner && views.size && !views.has(owner))
                return;
            all.push(unit);
            // The size/link filter is for standalone controls only: a card, a list row or
            // one of our covers is the primary stop of the page whatever its size.
            let isContainer = false;
            try { isContainer = typeof unit.matches === 'function' && unit.matches(CONTAINER_UNITS); } catch (error) { isContainer = false; }
            if (isContainer || pickable(unit, false))
                found.push(unit);
        };
        for (const element of document.querySelectorAll(FOCUSABLE_SELECTOR))
            push(element);
        // In selection mode the checkboxes are the stops and the cards are not.
        if (selectionMode()) {
            for (const box of document.querySelectorAll('.chkItemSelect'))
                push(box);
        }
        if (started && typeof performance !== 'undefined' && performance.now)
            lastRebuildMs = Math.round((performance.now() - started) * 10) / 10;
    };

    const candidates = (includeSmall = false) => {
        if (structureDirty) {
            buildCandidates();
            structureDirty = false;
            geometryDirty = false;
        } else if (geometryDirty) {
            // The list still stands; only the rectangles moved with the scroll.
            rectCache = new Map();
            geometryDirty = false;
        }
        return (includeSmall ? smallCandidateCache : candidateCache) || [];
    };

    /**
     * Rebuild the list in the frame *after* the document changed, not inside the key
     * handler that discovered it.
     *
     * Rebuilding forces the page's style and layout to settle, and right after Emby has
     * re-rendered a row that costs 30-50ms on this box (measured with `lastRebuildMs`).
     * Left to the key press, every second press carried that cost before the highlight
     * could move - the alternating 3ms / 47-73ms presses. It is therefore done at the end
     * of the task that mutated the page (a microtask), which is where the frame has to lay
     * the page out for its paint anyway; the press that follows finds a warm list and
     * costs 2-10ms.
     *
     * A rAF was tried first and lost the race: Emby re-renders the recycled rows in its own
     * frame callback, so the scheduled rebuild ran *after* the next press had already
     * measured the page (measured: presses of 47-73ms came straight back).
     */
    let warmScheduled = false;
    const warmCandidates = () => {
        if (warmScheduled || !active || suspended || !structureDirty)
            return;
        warmScheduled = true;
        Promise.resolve().then(() => {
            warmScheduled = false;
            if (!active || suspended || !structureDirty)
                return;
            try {
                candidates();
            } catch (error) { /* the next press rebuilds synchronously */ }
        });
    };

    const rectOf = element => {
        const cached = rectCache && rectCache.get(element);
        if (cached)
            return cached;
        const rect = element.getBoundingClientRect();
        const value = {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            centerX: rect.left + rect.width / 2,
            centerY: rect.top + rect.height / 2
        };
        if (rectCache)
            rectCache.set(element, value);
        return value;
    };

    // Distance from `from` to `to` in one direction, or null when `to` is not
    // ahead of `from` on the primary axis. `aligned` reports whether the two
    // overlap on the perpendicular axis, which is what "same row/column" means.
    const score = (from, to, axis) => {
        const primaryFrom = axis.horizontal ? from.centerX : from.centerY;
        const primaryTo = axis.horizontal ? to.centerX : to.centerY;
        const delta = (primaryTo - primaryFrom) * axis.forward;
        // Two pixels of difference is not "ahead": the tab row's own entries measure 81
        // and 82 from the top, and without this an "up" press slid sideways along the
        // row instead of climbing to the header icons.
        if (delta <= 2)
            return null;
        const fromStart = axis.horizontal ? from.top : from.left;
        const fromEnd = axis.horizontal ? from.bottom : from.right;
        const toStart = axis.horizontal ? to.top : to.left;
        const toEnd = axis.horizontal ? to.bottom : to.right;
        const overlap = Math.min(fromEnd, toEnd) - Math.max(fromStart, toStart);
        const misalignment = overlap > 0
            ? 0
            : (toStart > fromStart ? toStart - fromEnd : fromStart - toEnd);
        const smaller = Math.min(fromEnd - fromStart, toEnd - toStart);
        const aligned = overlap > 0 && (smaller <= 0 || overlap >= smaller * ALIGN_OVERLAP_RATIO);
        return { value: delta + misalignment * PERPENDICULAR_PENALTY, aligned, delta };
    };

    const setRing = element => {
        if (current && current !== element)
            current.classList?.remove(FOCUS_CLASS);
        current = element || null;
        if (current)
            current.classList?.add(FOCUS_CLASS);
    };

    const scrollIntoView = element => {
        if (typeof element.scrollIntoView !== 'function')
            return;
        try {
            element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        } catch (error) {
            // Older engines only accept the boolean form.
            try {
                element.scrollIntoView(false);
            } catch (inner) { /* focus still moved */ }
        }
    };

    const ensureFocusable = element => {
        if (typeof element.setAttribute !== 'function')
            return;
        try {
            if (typeof element.matches === 'function' && element.matches(NATIVELY_FOCUSABLE))
                return;
            element.setAttribute('tabindex', '-1');
        } catch (error) {
            // Without a tabindex the focus simply will not move.
        }
    };

    /**
     * Whether this stop needs the browser's real focus. Measured on the box: calling
     * focus() on a cover costs 34-46ms, because the engine restyles the whole document
     * for :focus/:focus-within and Emby's focus containers run their own logic - while
     * the style and rectangle queries our own layer does cost under 2ms. That single
     * call was the entire per-press stall. Our highlight is a class of ours, so cards
     * and rows only need that; text fields, editors and dialog content keep the real
     * focus, because typing and the page's own dismissal logic depend on it.
     */
    const needsRealFocus = element => {
        if(element?.classList?.contains('tgs-episode') || element?.classList?.contains('tg-cover')) return true;
        const tag = String(element?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select')
            return true;
        if (element?.isContentEditable)
            return true;
        return !!element?.closest?.('.dialog, .dialogContainer, .promptDialog, .actionSheet, form');
    };

    const focusElement = (element, band) => {
        if (!element)
            return false;
        const previous=current;
        ensureFocusable(element);
        setRing(element);
        rememberAnchor(element);
        if (needsRealFocus(element)) {
            try {
                element.focus({ preventScroll: true });
            } catch (error) {
                try {
                    element.focus();
                } catch (inner) {
                    return false;
                }
            }
        }
        // Scroll only when the highlight would not be visible where it already is.
        // Measured: scrolling on every press made Emby's virtual scroller rebuild a row
        // each time, and the next press then had to pay for that rebuild. The horizontal
        // check matters for the tab strip and the poster rails, which `clearOfBand`
        // (vertical only) says nothing about.
        const behavior=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'auto':'smooth';
        if(element.closest?.('.mainDetailButtons')){
            const page=scrollerOf(element);
            if(page&&page.scrollTop>0&&!previous?.closest?.('.mainDetailButtons'))page.scrollTo({top:0,behavior});
            return true;
        }
        if(element.matches?.('.tgs-episode')){
            const rail=element.parentElement,row=rail.parentElement;
            const rect=element.getBoundingClientRect(),bounds=rail.getBoundingClientRect();
            rail.scrollTo({left:rail.scrollLeft+rect.left-bounds.left-(rail.clientWidth-rect.width)/2,behavior});
            if(!previous||!row.contains(previous)){
                const page=scrollerOf(row);
                if(page)page.scrollTo({top:page.scrollTop+row.getBoundingClientRect().top-visibleBand().top-8,behavior});
            }
            element.dispatchEvent(new Event('tgs-episode-selected'));
            return true;
        }
        const rect = rectOf(element);
        const offscreen = !band ||
            !clearOfBand(rect, band) ||
            rect.left < (Number(band.left) || 0) - 1 ||
            rect.right > (Number(band.right) || 0) + 1;
        if (offscreen)
            scrollIntoView(element);
        return true;
    };

    // Where the focus was last seen, so a re-render can put it back near there
    // instead of at the first seed selector (which is what dropped the viewer back
    // to the top-left of the list every time the page replaced its nodes).
    const rememberAnchor = element => {
        if (!element || typeof element.getBoundingClientRect !== 'function')
            return;
        // The cached rectangle is used when there is one; a fresh query here would undo
        // the point of caching it.
        const rect = rectOf(element);
        if (!rect || (rect.right - rect.left === 0 && rect.bottom - rect.top === 0))
            return;
        anchorRect = rect;
        anchorClass = String(element.className || '');
    };

    // Whether this control takes text. A `<input>` is not automatically a field: the
    // multi-select checkboxes Emby puts inside every card are inputs too, and treating
    // them as fields meant that pressing OK on one opened the client's text dialog
    // instead of toggling the item. Only the text-ish types are fields; the browser's
    // own default for a missing `type` is "text".
    const isEditable = element =>
        !!element &&
        (element.isContentEditable === true ||
            element.tagName === 'TEXTAREA' ||
            (element.tagName === 'INPUT' && EDITABLE_TYPES.includes(String(element.type || 'text').toLowerCase())));

    const seedElement = () => {
        for (const selector of SEED_SELECTORS) {
            const element = Array.from(document.querySelectorAll?.(selector) || []).find(usable);
            if (usable(element))
                return element;
        }
        const list = candidates();
        return list.length ? list[0] : null;
    };

    // The seed selectors name the shapes the page renders (`.cardBox`), but a focus
    // *unit* is the element the highlight is painted on (`.card`). Seeding used to skip
    // that normalisation, so a freshly opened grid carried the focus class on a node
    // that no stylesheet rule matched - the first direction press is what made any
    // highlight appear at all (measured: state().focused was
    // "cardBox cardBox-touchzoom cardBox-bottompadded tgs-tv-focus" on a library route).
    const seedUnit = () => focusUnit(seedElement());

    const focusFirst = () => {
        if (!active || suspended)
            return false;
        return focusElement(seedUnit());
    };

    // Nearest neighbour in the pressed direction. Returns false (and leaves the
    // focus alone) when nothing is ahead: a dead end must not move the focus.
    // --- Scrolling and the header band ---------------------------------------
    //
    // A television list scrolls; it does not hand the focus to the header while there
    // is still content in the pressed direction. Measured on the item route, whose
    // header is `position: fixed` and 88px tall: with the page scrolled to
    // scrollTop=600, one press of "up" put the focus on a card at y=63 - completely
    // behind the header, so nothing looked selected - and the next press escaped into
    // `.skinHeader` chrome. The viewer reported exactly that ("按上键时整个页面应该
    // 往上滑，而不是直接跳到导航栏").
    //
    // A move is therefore resolved in four passes:
    //   1. candidates inside the focused element's own scroller that are clear of the
    //      header band - the ordinary case;
    //   2. candidates inside that scroller that are behind the header or off-screen:
    //      take one and scroll it into the band first, which is what makes the page
    //      move instead of the highlight appearing to jump;
    //   3. everything else (header chrome, footer, dialogs) - reachable once the focused
    //      element sits in the first/last row of the visible band, which is where a
    //      viewer expects the navigation to be (see escapesToChrome below).

    // A scroll container the focus may live in, looked up by axis. The vertical test
    // alone is not enough: the tab strip (图一) and the poster rails scroll
    // *horizontally*, so a left/right press could pick a tab that was outside the strip
    // and never bring it into view.
    let scrollerCacheY = new WeakMap();
    let scrollerCacheX = new WeakMap();
    const scrollerByAxis = (element, axis) => {
        if (!element || typeof getComputedStyle !== 'function')
            return null;
        // The walk costs a `getComputedStyle` per ancestor (~0.2ms each, measured), so the
        // answer is remembered per element until the document changes.
        const cache = axis === 'y' ? scrollerCacheY : scrollerCacheX;
        if (cache.has(element))
            return cache.get(element);
        let found = null;
        let node = element.parentElement;
        while (node && node !== document.documentElement) {
            const style = getComputedStyle(node);
            if (axis === 'y') {
                if ((style.overflowY === 'auto' || style.overflowY === 'scroll') &&
                    node.scrollHeight > node.clientHeight + 4) {
                    found = node;
                    break;
                }
            } else if ((style.overflowX === 'auto' || style.overflowX === 'scroll') &&
                node.scrollWidth > node.clientWidth + 4) {
                found = node;
                break;
            }
            node = node.parentElement;
        }
        cache.set(element, found);
        return found;
    };

    const scrollerOf = element => scrollerByAxis(element, 'y');
    const horizontalScrollerOf = element => scrollerByAxis(element, 'x');

    // The bottom edge of the header chrome that floats over the content. A header that
    // scrolls away with the page (measured on the library route) hides nothing and must
    // not count.
    const headerBandBottom = () => {
        const header = document.querySelector?.('.skinHeader');
        if (!header || typeof getComputedStyle !== 'function' || typeof header.getBoundingClientRect !== 'function')
            return 0;
        const style = getComputedStyle(header);
        if (style.position !== 'fixed' && style.position !== 'sticky')
            return 0;
        const rect = header.getBoundingClientRect();
        if (rect.height <= 0 || rect.width <= 0 || rect.top > 1)
            return 0;
        return rect.bottom;
    };

    const visibleBand = () => ({
        top: headerBandBottom(),
        bottom: Number(typeof window !== 'undefined' ? window.innerHeight : 0) || 0,
        left: 0,
        right: Number(typeof window !== 'undefined' ? window.innerWidth : 0) || 0
    });

    // Whether the highlight would actually be seen at this rectangle: its top edge
    // inside the band, with a sliver of the element showing.
    const clearOfBand = (rect, band) => {
        if (band.bottom <= band.top)
            return true;
        if (rect.bottom <= band.top || rect.top >= band.bottom)
            return false;
        const sliver = Math.min(32, Math.max(8, (rect.bottom - rect.top) / 2));
        return rect.top >= band.top - 1 && rect.top <= band.bottom - sliver;
    };

    // Scroll the element's own scroller until the element sits just inside the band.
    const revealInBand = (element, scroller, band, horizontal) => {
        if (!scroller || typeof element?.getBoundingClientRect !== 'function')
            return;
        const rect = element.getBoundingClientRect();
        if (horizontal) {
            // A rail or a tab strip: only move it when the target is actually outside the
            // visible range, and then by the smallest amount that brings it in.
            const left = Number(band.left) || 0;
            const right = Number(band.right) || 0;
            if (rect.left >= left - 1 && rect.right <= right + 1)
                return;
            const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
            let target = scroller.scrollLeft;
            if (rect.left < left)
                target = scroller.scrollLeft + rect.left - left - 12;
            else if (rect.right > right)
                target = scroller.scrollLeft + rect.right - right + 12;
            target = Math.max(0, Math.min(target, max));
            if (target !== scroller.scrollLeft) {
                scroller.scrollLeft = target;
                invalidateRects();
            }
            return;
        }
        if (typeof scroller.scrollTop !== 'number')
            return;
        // Scroll by the smallest amount that brings the element inside the band, and not
        // at all when it is already there. Pinning the target to the top of the band
        // (what this used to do) scrolled a full screen on every press that crossed an
        // edge, and each of those scrolls makes Emby's virtual scroller rebuild a row -
        // measured as a 66-235ms long task right after the press.
        const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        let target = scroller.scrollTop;
        if (rect.top < band.top)
            target = scroller.scrollTop + rect.top - band.top - 12;
        else if (rect.bottom > band.bottom)
            target = scroller.scrollTop + rect.bottom - band.bottom + 12;
        else
            return;
        target = Math.max(0, Math.min(target, max));
        if (target !== scroller.scrollTop) {
            scroller.scrollTop = target;
            invalidateRects();
        }
    };

    // A scroller that cannot move any further in this direction is at its boundary.
    // Only there may a direction press leave the content for the header chrome.
    const atScrollBoundary = (scroller, direction) => {
        if (!scroller)
            return true;
        if (direction === 'up')
            return scroller.scrollTop <= 1;
        if (direction === 'down')
            return scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
        return true;
    };

    // The page's own chrome: the header (icons and tab row), the navigation drawer and
    // dialogs. These are focus lanes of their own - a press inside one stays inside it
    // until a direction has nowhere left to go, which is what makes the ladder
    // grid -> toolbar -> tab row -> header icons work.
    const CHROME_SELECTOR = '.skinHeader, .mainDrawer, .dialogContainer, .actionSheet, .promptDialog';
    const isChrome = element => !!(element && typeof element.closest === 'function' && element.closest(CHROME_SELECTOR));

    const move = direction => {
        const axis = AXES[direction];
        if (!axis)
            return false;
        // While a text field is being edited the D-pad steps the caret instead of
        // moving the focus, which would strand the viewer mid-input. Self-heal if
        // the layer ever ends up in this mode without an editable target: a wedged
        // editing flag would otherwise make the remote unusable.
        if (editing && !isEditable(document.activeElement))
            editing = false;
        if (editing) {
            if (axis.horizontal)
                return caretStep(direction === 'left' ? -1 : 1);
            return true;
        }
        const modal = overlayScope();
        if(!modal && direction==='left' && (current?.matches?.('.tgs-detail-actions > :first-child,.tgs-episode-rail > :first-child')) &&
            window.TigerestTvCatalog?.openDetailDrawer?.())return true;
        if (modal?.classList?.contains('mainDrawer')) {
            if (direction === 'right') return closeOverlayScope();
            if (!modal.contains(current)) { focusDrawer(modal); return true; }
            if (direction === 'left') return true;
        }
        if (!modal && direction === 'left' && current?.classList?.contains('card') &&
            current.closest?.('.vertical-wrap') && !document.documentElement.classList.contains('withFullDrawer')) {
            const previous = current.previousElementSibling;
            if (!previous?.classList.contains('card') || rectOf(previous).left >= rectOf(current).left - 1) {
                const toggle = document.querySelector('.headerMenuButton');
                if (toggle) { rememberDrawerReturn(); toggle.click(); syncDrawerState(); return true; }
            }
        }
        if (!usable(current)) {
            if (current)
                setRing(null);
            return focusFirst();
        }
        if (!modal && !axis.horizontal && current.classList?.contains('tgs-episode')) {
            const section = current.closest('.tgs-episode-season');
            if (section) {
                const seasons = section.parentElement.children;
                const next = seasons[Array.prototype.indexOf.call(seasons, section) + axis.forward];
                const rail = next?.querySelector('.tgs-episode-rail');
                if (rail?.children.length) {
                    const column = Array.prototype.indexOf.call(current.parentElement.children, current);
                    const target = rail.children[Math.min(column, rail.children.length - 1)];
                    userDriven = true;
                    focusElement(target, visibleBand());
                    return true;
                }
            }
        }
        if(axis.horizontal && (current.classList?.contains('tgs-episode') || current.parentElement?.classList?.contains('tg-cover-list'))) {
            const next = direction === 'right' ? current.nextElementSibling : current.previousElementSibling;
            if(next) {
                userDriven=true;
                focusElement(next, visibleBand());
                if(!next.matches('.tgs-episode'))next.scrollIntoView({block:'nearest',inline:'center',behavior:'auto'});
            } else if(direction==='left' && current.classList.contains('tg-cover')) {
                const home=current.closest('.tg-home');
                const library=home?.querySelector('.tg-library.is-selected') || home?.querySelector('.tg-library');
                if(library){userDriven=true; return focusElement(library);}
            }
            return true;
        }
        const from = rectOf(current);
        // How far off-axis a candidate may sit and still be reachable. Measured on
        // the television: pressing down on the "more" link (70px wide, at x=1145)
        // moved the focus 854px sideways onto a cover at x=291, because the only
        // candidate below was accepted regardless of how far off it was. A press
        // now reaches at most about one item off-axis; beyond that the focus stays
        // put, which is what a viewer expects from a direction key.
        const perpendicularLimit = Math.max(axis.horizontal ? (from.bottom - from.top) : (from.right - from.left), PERPENDICULAR_LIMIT_MIN);
        const band = visibleBand();
        const verticalScroller = scrollerOf(current);
        const horizontalScroller = horizontalScrollerOf(current);
        // A press along a rail scrolls that rail, a press across the page scrolls the
        // page; containment follows the axis so a header tab is not treated as "outside
        // the grid" merely because the grid is what scrolls underneath it.
        const scroller = axis.horizontal ? (horizontalScroller || verticalScroller) : verticalScroller;
        const scrollerIsHorizontal = axis.horizontal && !!horizontalScroller && horizontalScroller !== verticalScroller;
        // Stay in the current row/column whenever it has a neighbour there. A header or
        // overlay control that merely sits close by must not steal a left/right press;
        // only when the row has no neighbour at all may the move fall through to a
        // candidate that is merely nearby.
        const nearest = (list, options) => {
            const relax = !!(options && options.relaxed);
            const ignoreAligned = !!(options && options.ignoreAligned);
            // Crossing between lanes compares pure distance along the pressed axis: the
            // tab row sits 254px above a grid card but starts 50px to the side, and the
            // off-axis penalty would otherwise hand the press to an x-aligned header icon
            // that is two rows further away.
            const weight = entry => (ignoreAligned ? entry.delta : entry.value);
            let aligned = null;
            let best = null;
            for (const entry of list) {
                if (best === null || weight(entry) < weight(best))
                    best = entry;
                if (entry.aligned && (aligned === null || weight(entry) < weight(aligned)))
                    aligned = entry;
            }
            if (aligned && !ignoreAligned)
                return aligned.element;
            if (!best)
                return null;
            // Chrome lanes do not share the content's x geometry - the tab row starts at
            // x=292 while the header icons sit at x=50 - so the "one item off-axis" limit
            // that protects a grid from diagonal jumps must not apply when crossing
            // between lanes (measured: it blocked the tab row entirely).
            const limit = relax ? Number.MAX_SAFE_INTEGER : perpendicularLimit;
            return nearEnough(from, best.element, axis, limit) ? best.element : null;
        };
        const collect = (list, rejected) => {
            const content = [];
            const blocked = [];
            const chrome = [];
            for (const element of list) {
                if (element === current || rejected.has(element))
                    continue;
                const candidate = score(from, rectOf(element), axis);
                if (!candidate)
                    continue;
                const rect = rectOf(element);
                const entry = { element, value: candidate.value, delta: candidate.delta, aligned: candidate.aligned };
                const contained = !scroller || (typeof scroller.contains === 'function' && scroller.contains(element));
                if (isChrome(element)) {
                    // Chrome is a candidate only while it is on screen: Emby slides the
                    // whole header away as the page scrolls (measured: translated to
                    // y=-146), and focusing an off-screen control would leave the viewer
                    // with no visible highlight at all.
                    if (rect.bottom > 1 && rect.top < band.bottom - 1)
                        chrome.push(entry);
                } else if (contained) {
                    if (clearOfBand(rect, band))
                        content.push(entry);
                    else
                        blocked.push(entry);
                } else {
                    chrome.push(entry);
                }
            }
            return { content, blocked, chrome };
        };
        // Which lane the press belongs to. Measured on the library route: with the focus
        // in the header, a left/right press was resolved against the *content* - the
        // tabs and icons are inside the page container, so they looked "in scope" and the
        // sort toolbar under the header kept winning - which the viewer reported as
        // "按左右会直接跳到下面网格". Chrome stays chrome until a press has nowhere left
        // to go inside it; that is what makes the ladder
        // grid -> toolbar -> tab row -> header icons work in both directions.
        const currentInChrome = isChrome(current);
        const choose = list => {
            const primary = currentInChrome ? list.chrome : list.content;
            const secondary = currentInChrome ? list.content : list.blocked;
            let chosen = nearest(primary, currentInChrome ? {} : null);
            let reveal = false;
            if (!chosen && !currentInChrome) {
                chosen = nearest(list.blocked);
                reveal = !!chosen;
            }
            if (!chosen)
                chosen = nearest(secondary, currentInChrome ? { relaxed: true } : null);
            if (!chosen && escapesToChrome(scroller, from, band, direction))
                // Entering chrome from the content: take the *nearest* lane above/below
                // rather than one that happens to share the card's x range. Measured, the
                // x-aligned header icon won over the tab row that sits directly above the
                // grid, so the viewer's "up" landed on an icon and never on 节目/推荐.
                chosen = nearest(list.chrome, { relaxed: true, ignoreAligned: true });
            return { chosen, reveal };
        };

        // A candidate may still turn out to be `visibility: hidden` or transparent; the
        // style check that catches it is the expensive one, so it is asked only about the
        // element that is about to take the focus. A rejection re-runs the (cache-only)
        // scan once or twice, never the enumeration.
        const rejected = new Set();
        let chosen = null;
        let reveal = false;
        for (let attempt = 0; attempt < 3; attempt++) {
            const list = collect(candidates(attempt > 0), rejected);
            const pick = choose(list);
            if (!pick.chosen)
                break;
            if (styleVisible(pick.chosen)) {
                chosen = pick.chosen;
                reveal = pick.reveal;
                break;
            }
            rejected.add(pick.chosen);
        }
        if (!chosen)
            return false;
        userDriven = true;
        if (!axis.horizontal && scroller && chosen.matches?.('.card') &&
            current.closest?.('.vertical-wrap') && chosen.closest?.('.vertical-wrap') === current.closest('.vertical-wrap')) {
            // Showing only the top of the next row never makes Emby mount the row after it.
            const rect = rectOf(chosen);
            const target = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight,
                scroller.scrollTop + rect.centerY - (band.top + band.bottom) / 2));
            if (Math.abs(target - scroller.scrollTop) > 1) {
                scroller.scrollTop = target;
                invalidateRects();
            }
        } else if (reveal&&!chosen.closest?.('.mainDetailButtons,.tgs-episode-rail'))
            revealInBand(chosen, scroller, band, scrollerIsHorizontal);
        else if (isChrome(chosen)) {
            // The tab strip scrolls horizontally on its own; the page underneath it must
            // not be scrolled to reach a tab (that is what made the strip unusable).
            const rail = horizontalScrollerOf(chosen);
            if (rail)
                revealInBand(chosen, rail, band, true);
        }
        return focusElement(chosen, band);
    };

    /**
     * Whether a direction press may leave the content for the fixed chrome (header, tab
     * row, dialogs).
     *
     * This used to be "the scroller is back at scrollTop <= 1", which made the header
     * unreachable in any real library: measured on a 681-item grid the scroller sat at
     * scrollTop=8811, so twelve presses of "up" never reached the tab row the viewer was
     * looking at. The question is a *visual* one - is there anything left to see in that
     * direction inside the content? - so it is answered from the focused rectangle: the
     * element is already in the first/last row of the visible band, or the scroller cannot
     * move that way at all.
     */
    const escapesToChrome = (scroller, from, band, direction) => {
        if (!scroller)
            return true;
        if (!atScrollBoundary(scroller, direction) && !edgeOfBand(from, band, direction))
            return false;
        return true;
    };

    const edgeOfBand = (rect, band, direction) => {
        if (band.bottom <= band.top)
            return true;
        const sliver = Math.min(48, Math.max(16, (rect.bottom - rect.top) / 2));
        if (direction === 'up')
            return rect.top <= band.top + sliver;
        if (direction === 'down')
            return rect.bottom >= band.bottom - sliver;
        return true;
    };

    // Whether `element` is close enough to the perpendicular axis of `from` to be
    // reached without an aligned neighbour.
    const nearEnough = (from, element, axis, limit) => {
        if (!element)
            return false;
        const to = rectOf(element);
        const fromStart = axis.horizontal ? from.top : from.left;
        const fromEnd = axis.horizontal ? from.bottom : from.right;
        const toStart = axis.horizontal ? to.top : to.left;
        const toEnd = axis.horizontal ? to.bottom : to.right;
        const overlap = Math.min(fromEnd, toEnd) - Math.max(fromStart, toStart);
        if (overlap > 0)
            return true;
        const misalignment = toStart > fromStart ? toStart - fromEnd : fromStart - toEnd;
        return misalignment <= limit;
    };

    const caretStep = delta => {
        const element = document.activeElement;
        if (!isEditable(element))
            return false;
        const length = typeof element.value === 'string' ? element.value.length : 0;
        const start = typeof element.selectionStart === 'number' ? element.selectionStart : length;
        const end = typeof element.selectionEnd === 'number' ? element.selectionEnd : start;
        if (start !== end) {
            // A selection collapses towards the caret first, like a normal edit.
            const collapsed = delta < 0 ? start : end;
            element.setSelectionRange?.(collapsed, collapsed);
            return true;
        }
        const next = Math.min(Math.max(start + delta, 0), length);
        element.setSelectionRange?.(next, next);
        return true;
    };

    const exitEditing = () => {
        editing = false;
        return true;
    };

    // Writes into a page field the way a person would: the native setter plus the
    // events the page's own form validation listens for.
    const setFieldValue = (element, text) => {
        const prototype = element.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement?.prototype : window.HTMLInputElement?.prototype;
        const descriptor = prototype && Object.getOwnPropertyDescriptor(prototype, 'value');
        try {
            if (descriptor && descriptor.set) descriptor.set.call(element, text);
            else element.value = text;
        } catch (error) {
            element.value = text;
        }
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
    };

    // A human label for the text dialog. Emby marks its login fields up with a
    // separate <label>, so the field's id (embyinput0) must not be used as a title.
    const fieldLabel = element => {
        if (!element)
            return '';
        const explicit = element.getAttribute?.('aria-label');
        if (explicit)
            return String(explicit).trim();
        if (element.placeholder)
            return String(element.placeholder).trim();
        const id = element.id;
        if (id) {
            const labelled = document.querySelector?.(`label[for="${id}"]`);
            const text = labelled?.textContent?.trim();
            if (text)
                return text;
        }
        const wrapped = element.closest?.('label')?.textContent?.trim();
        if (wrapped)
            return wrapped;
        // Emby places a label just above the field inside the same container.
        const container = element.parentElement;
        for (let node = container?.previousElementSibling; node; node = node.previousElementSibling) {
            const text = node.textContent?.trim();
            if (text)
                return text;
        }
        const inside = container?.querySelector?.('label,inputLabel');
        return inside?.textContent?.trim() || '';
    };

    // Resolves to { available, text }. `available: false` means there is no client
    // bridge at all, and only then may the caller fall back to in-page caret
    // editing: an error or a timeout must not, or the layer would stop moving the
    // focus for the rest of the session (typing a password with a remote takes
    // longer than the default bridge timeout).
    const requestText = async element => {
        const api = window.tigerestAndroidApi?.system;
        if (!api?.requestTextInput)
            return { available: false };
        try {
            const password = String(element.type || '').toLowerCase() === 'password';
            const text = await api.requestTextInput(String(element.value || ''),fieldLabel(element),password);
            return { available: true, text };
        } catch (error) {
            return { available: true, text: null };
        }
    };

    // What a press of OK actually clicks.
    //
    // A focus unit is a *container*: Emby renders a library card as
    // `<div class="card"><div class="cardBox">…<button class="cardContent …">`, and
    // clicking the container does nothing, because a click event travels up the tree
    // and never reaches a control that is *inside* it. Measured on the box: calling
    // `.cardBox.click()` left the route at `#!/tv?parentId=…`, while
    // `.cardContent.click()` opened `#!/item?id=…`. Every press of OK on a poster did
    // nothing at all before this.
    //
    // The order matters: the multi-select checkbox is the stop while selection mode is
    // on, then the card's own action, then anything else the page wired up.
    const ACTIVATION_SELECTORS = [
        '.chkItemSelect',
        '.cardContent',
        'a[href]',
        '.btnPlay',
        '.detailButton',
        'button:not([disabled])',
        '.emby-button',
        'input[type="checkbox"]'
    ];

    const activationTarget = unit => {
        if (!unit || typeof unit.querySelectorAll !== 'function')
            return unit;
        // The checkbox is only the stop while the page is in multi-select mode. Outside
        // it the checkbox is still in the DOM (and still "visible" to the checks below),
        // so clicking it would silently enter selection mode instead of opening the
        // item - measured on the box: OK on a poster flipped the grid into multi-select
        // and the route never changed.
        const selectors = selectionMode()
            ? ACTIVATION_SELECTORS
            : ACTIVATION_SELECTORS.filter(selector => selector !== '.chkItemSelect');
        for (const selector of selectors) {
            let found = [];
            try {
                found = unit.querySelectorAll(selector);
            } catch (error) {
                continue;
            }
            for (const element of found) {
                if (element === unit || !usable(element) || element.classList?.contains('hide'))
                    continue;
                return element;
            }
        }
        return unit;
    };

    const activate = () => {
        const modal = overlayScope();
        if (modal?.classList?.contains('mainDrawer') && !modal.contains(current)) {
            focusDrawer(modal); return true;
        }
        if (!usable(current))
            return focusFirst();
        const id = itemKey(current);
        if(id && !modal && typeof location !== 'undefined') {
            const scroller=scrollerOf(current);
            if(savedStops.size >= 32) savedStops.delete(savedStops.keys().next().value);
            const stop={id,top:scroller?.scrollTop || 0,left:horizontalScrollerOf(current)?.scrollLeft || 0};
            savedStops.set(location.href,stop);
            playingEpisode=current.dataset?.episodeId || current.matches?.('.tg-cover[data-resume]') ? {...stop,href:location.href} : null;
        }
        userDriven = true;
        if (isEditable(current)) {
            const target = current;
            if (!window.tigerestAndroidApi?.system?.requestTextInput) {
                // No client bridge (desktop-like page): edit in place with the caret.
                editing = true;
                return true;
            }
            requestText(target).then(result => {
                if (!result.available) {
                    editing = true;
                    return;
                }
                if (result.text === null || result.text === undefined)
                    return;
                setFieldValue(target, result.text);
            });
            return true;
        }
        editing = false;
        const target = activationTarget(current);
        try {
            target.click();
        } catch (error) {
            if (target === current)
                return false;
            try {
                current.click();
            } catch (inner) {
                return false;
            }
        }
        return true;
    };

    const openDialog = () =>
        typeof document.querySelector === 'function' ? document.querySelector('dialog[open]') : null;

    const settingsOverlay = () =>
        typeof document.getElementById === 'function' ? document.getElementById('tigerest-settings-overlay') : null;

    // Routes that have nothing behind them inside the client. Emby's client is a
    // hash-routed single-page app, so "one page back" is a history step, and the
    // app should only close on the route the viewer started from.
    const isRootRoute = () => {
        const hash = String(location.hash || '');
        return hash === '' || hash === '#' || hash === '#!' ||
            hash.indexOf('#!/home') === 0 || hash.indexOf('#!/startup') === 0;
    };

    // Back handles whatever the page opened, then steps back exactly one page.
    // Returns "closed" (an overlay was dismissed), "navigated" (the route moved
    // back) or "root" (nothing behind this page, so the client may close).
    //
    // The history step has to happen here rather than through the native view:
    // measured on the television, WebView.canGoBack() is false for these
    // same-document hash navigations while history.back() works, so delegating it
    // exited the application instead of going back a page.
    // Closes whatever overlay the page has opened (measured: Emby's drawer is a modal
    // toggled by the header menu button, and it stays open across route changes if
    // nothing closes it, which left a half-open menu over the next page). Returns true
    // when something was closed.
    const closeOverlayScope = () => {
        const scope = overlayScope();
        if (!scope) {
            clearDrawerState();
            return false;
        }
        const isDrawer = scope.classList?.contains('mainDrawer');
        if (isDrawer && document.documentElement.classList.contains('tgs-detail-menu'))
            return window.TigerestTvCatalog.closeDetailDrawer();
        const toggle = isDrawer && (document.querySelector?.('.drawer-backdrop') || document.querySelector?.('.headerMenuButton'));
        try {
            if (toggle)
                toggle.click();
        } catch (error) { /* fall through to hiding it directly */ }
        invalidateCache();
        if ((!isDrawer || !toggle) && overlayScope() === scope)
            scope.classList?.add('hide');
        invalidateCache();
        if (isDrawer) syncDrawerState();
        return true;
    };

    /**
     * Tells the stylesheet that the sidebar is really on screen, so the content can
     * move aside (see native/tvLayout.css). Keyed off the drawer's own geometry rather
     * than Emby's html.withDialogOpen, which also covers dialogs and - measured - is
     * still present after the drawer has been closed.
     */
    const DRAWER_STATE_CLASS = 'tgs-tv-drawer-open';
    const clearDrawerState = () => {
        document.documentElement?.classList?.remove(DRAWER_STATE_CLASS);
    };
    const rememberDrawerReturn = () => {
        if (!current || drawerReturn || current.closest?.('.mainDrawer')) return;
        const scroller = scrollerOf(current);
        drawerReturn = {node:current, href:location.href, scroller, top:scroller?.scrollTop || 0};
    };
    const focusDrawer = drawer => {
        const selected = drawer.querySelector?.('.navMenuOption-selected');
        const first = usable(selected) ? selected : candidates().find(e => drawer.contains(e));
        if (first) { userDriven = true; focusElement(first); }
    };
    const syncDrawerState = () => {
        const drawer = document.querySelector?.('.mainDrawer');
        if (drawer && observedDrawer !== drawer && typeof MutationObserver === 'function') {
            chromeObserver?.disconnect();
            observedDrawer = drawer;
            chromeObserver = new MutationObserver(() => { invalidateCache(); syncDrawerState(); });
            chromeObserver.observe(drawer, {attributes:true, attributeFilter:['class']});
        }
        const wasOpen = document.documentElement?.classList?.contains(DRAWER_STATE_CLASS);
        const shown = !!drawer && (document.documentElement?.classList?.contains('tgs-catalog-detail')
            ? document.documentElement.classList.contains('tgs-detail-menu')
            : !document.documentElement?.classList?.contains('withFullDrawer') &&
            !!drawer.classList?.contains('drawer-open') &&
            !drawer.classList?.contains('hide'));
        if (shown) {
            document.documentElement?.classList?.add(DRAWER_STATE_CLASS);
            if (!wasOpen) { rememberDrawerReturn(); invalidateCache(); focusDrawer(drawer); }
        } else {
            clearDrawerState();
            if (wasOpen) {
                const stop = drawerReturn;
                drawerReturn = null;
                invalidateCache();
                if (stop && stop.href === location.href && usable(stop.node)) {
                    focusElement(stop.node);
                    if (stop.scroller) stop.scroller.scrollTop = stop.top;
                }
            }
        }
        return shown;
    };

    const handleBack = () => {
        if (!active)
            return 'root';
        if (editing) {
            exitEditing();
            return 'closed';
        }
        const dialog = openDialog();
        if (dialog) {
            try {
                dialog.close?.();
                dialog.removeAttribute?.('open');
            } catch (error) { /* the page may own the dialog */ }
            requeue();
            return 'closed';
        }
        const overlay = settingsOverlay();
        if (overlay) {
            const close = overlay.querySelector?.('.tgs-close');
            if (close) {
                close.click();
                requeue();
                return 'closed';
            }
            return 'root';
        }
        // An overlay the page opened (Emby's drawer) closes first. Without this the
        // press walked the route underneath it, and on the home route it closed the
        // whole client while the drawer was still on screen.
        if (closeOverlayScope()) {
            requeue();
            return 'closed';
        }
        if (Date.now() < backGuardUntil)
            return 'navigated';
        // The home gallery tracks its own library context (it can leave a library
        // view without a route change), so it gets its turn before the generic
        // history step. Non-TV clients never reach this: the layer is inactive.
        const motion = window.TigerestHomeMotion;
        if (motion && typeof motion.handleNativeBack === 'function') {
            try {
                if (motion.handleNativeBack())
                    return 'navigated';
            } catch (error) { /* fall through to the history step */ }
        }
        if (isRootRoute() || Number(typeof history !== 'undefined' ? history.length : 0) <= 1)
            return 'root';
        backGuardUntil = Date.now() + BACK_GUARD_MS;
        try {
            if (typeof history.back !== 'function')
                return 'root';
            history.back();
        } catch (error) {
            return 'root';
        }
        return 'navigated';
    };

    const key = (action, direction, repeat) => {
        if(document.documentElement.classList.contains('tgs-entry-pending')){
            if(action==='activate'&&!repeat)window.TigerestTvCatalog?.retryEntry?.();
            return true;
        }
        if (!active || suspended)
            return false;
        inputRevision++;
        restoreStop=null;
        const now = Date.now();
        const stamp = String(action) + ':' + String(direction || '');
        if (repeat === true || repeat > 0) {
            // Held keys arrive faster than the page can settle; drop the ones
            // that would only repeat the previous move.
            if (stamp === lastKey && now - lastKeyAt < REPEAT_GUARD_MS)
                return true;
        }
        lastKey = stamp;
        lastKeyAt = now;
        inPress = true;
        // Note: the candidate list is *not* invalidated here any more. It is rebuilt when
        // the document actually changed (MutationObserver) or the page scrolled; an
        // unconditional rebuild on every press is what cost 94ms per key on the box.
        try {
            if (action === 'move')
                return move(direction);
            if (action === 'activate')
                return activate();
            return false;
        } finally {
            inPress = false;
            syncDrawerState();
        }
    };

    const onFocusIn = event => {
        if (!active)
            return;
        const target = event.target;
        if (target && target !== current) {
            setRing(target);
            // Page scripts focus their own controls: the injected header buttons do
            // this when they mount, which would otherwise leave a freshly opened
            // login page with its first focus on a header icon. Until the viewer
            // drives the focus themselves, pull it back onto the real content.
            if (!userDriven) {
                const preferred = seedUnit();
                if (preferred && preferred !== target && preferred !== focusUnit(target))
                    focusElement(preferred);
            }
        }
    };

    const onFocusOut = event => {
        if (!active)
            return;
        if (event.target === current && event.target !== document.activeElement)
            setRing(null);
    };

    // After navigation or a mutation the page may have replaced the focused
    // element (Emby re-renders rows, and its virtual scroller swaps nodes as the
    // viewer moves). Re-seed so the remote keeps working.
    const reseed = () => {
        if (!active || suspended)
            return;
        if (current && current.isConnected === false)
            setRing(null);
        if(restoreStop && Date.now() < restoreStop.until && !overlayScope()) {
            const stop=restoreStop;
            const card=Array.from(document.querySelectorAll('[data-episode-id],[data-item-id],[data-id]')).find(e=>itemKey(e)===stop.id && usable(e));
            if(card){
                if(!stop.playback)restoreStop=null;
                const target=focusUnit(card), scroller=scrollerOf(target), rail=horizontalScrollerOf(target);
                if(scroller && scroller.scrollTop!==stop.top)scroller.scrollTop=stop.top;
                if(rail && rail.scrollLeft!==stop.left)rail.scrollLeft=stop.left;
                if(current!==target){userDriven=true; invalidateRects(); focusElement(target,visibleBand());}
                return;
            }
        }
        // An overlay the page opened owns the remote: move the focus into it so the
        // viewer can see what is selected and drive it.
        const scope = overlayScope();
        if (scope?.classList?.contains('mainDrawer') && !scope.contains?.(current)) {
            focusDrawer(scope); return;
        }
        if (scope && !scope.contains?.(current)) {
            const first = candidates()[0];
            focusElement(first || scope);
            return;
        }
        if (!usable(current)) {
            // Put the focus back where it was rather than at the first element of
            // the list: the viewer was looking at something, and a re-render is not
            // a reason to move them.
            const near = anchorRect ? nearestTo(anchorRect) : null;
            if (near) {
                focusElement(near);
                return;
            }
            focusFirst();
            return;
        }
        // The viewer has not taken over yet: keep promoting the focus onto the
        // page's real content as the single-page app renders it.
        if (!userDriven) {
            const preferred = seedUnit();
            if (preferred && preferred !== current)
                focusElement(preferred);
            return;
        }
        // A route change renders its content after the route event, so the first
        // focus can land on injected header chrome. Until the new page settles,
        // hand it back to real content as soon as any exists.
        if (Date.now() < routeSettlingUntil && isHeaderChrome(current)) {
            const preferred = contentSeed();
            if (preferred && preferred !== current)
                focusElement(preferred);
        }
    };

    // The candidate closest to a remembered position, preferring one that shares
    // the same row/column so a re-render does not shuffle the viewer sideways.
    const nearestTo = anchor => {
        let best = null;
        let bestValue = null;
        for (const element of candidates()) {
            if (!usable(element) || element === current)
                continue;
            const rect = rectOf(element);
            const dx = rect.centerX - anchor.centerX;
            const dy = rect.centerY - anchor.centerY;
            const aligned = Math.abs(dx) <= (anchor.right - anchor.left) / 2 || Math.abs(dy) <= (anchor.bottom - anchor.top) / 2;
            const value = Math.sqrt(dx * dx + dy * dy) + (aligned ? 0 : PERPENDICULAR_LIMIT_MIN);
            if (bestValue === null || value < bestValue) {
                best = element;
                bestValue = value;
            }
        }
        return best;
    };

    const isHeaderChrome = element => {
        if (!element || typeof element.closest !== 'function')
            return false;
        try {
            return element.closest('.skinHeader') !== null;
        } catch (error) {
            return false;
        }
    };

    // The first seed selector that is not header chrome.
    const contentSeed = () => {
        for (const selector of SEED_SELECTORS) {
            if (selector.indexOf('header') !== -1)
                continue;
            const element = Array.from(document.querySelectorAll?.(selector) || []).find(usable);
            if (usable(element))
                return focusUnit(element);
        }
        return null;
    };

    // A hash route change in the single-page app: remember that the page is about
    // to re-render so the focus can be re-anchored and late content adopted.
    const onRouteChange = () => {
        if (!active)
            return;
        const saved=typeof location !== 'undefined' && savedStops.get(location.href);
        restoreStop=saved ? {...saved,until:Date.now()+2500} : null;
        if (!saved && typeof location !== 'undefined' && /^#!?\/item(?:\?|$)/i.test(location.hash)) {
            userDriven = false;
            anchorRect = null;
        }
        invalidateCache();
        // A new page must not appear underneath a menu that was left open on the old
        // one: arriving from the home gallery with the drawer still up was reported as
        // a broken layout.
        closeOverlayScope();
        routeSettlingUntil = Date.now() + ROUTE_SETTLE_MS;
        scheduleReseed();
        syncDrawerState();
    };

    const scheduleReseed = () => {
        if (!active || suspended)
            return;
        if (reseedTimer === null) {
            reseedTimer = setTimeout(() => {
                reseedTimer = null;
            }, RESEED_DEBOUNCE_MS);
        }
        if (settleTimer !== null)
            clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
            settleTimer = null;
            reseed();
        }, RESEED_SETTLE_MS);
    };

    const requeue = () => scheduleReseed();

    const suspend = () => {
        suspended = true;
        editing = false;
        setRing(null);
    };

    const resume = () => {
        suspended = false;
        return focusFirst();
    };

    const attach = () => {
        // The native player covers the same detail route, so dismissing it need not fire hashchange.
        // The Android bridge exists at document start; Emby's window.api alias can arrive later.
        const playerVisibility = (window.tigerestAndroidApi || window.api)?.player?.windowVisible;
        playerVisibility?.connect(shown=>{
            if(shown || !playingEpisode)return;
            const stop=playingEpisode; playingEpisode=null;
            if(stop.href!==location.href)return;
            restoreStop={...stop,playback:true,until:Date.now()+2500};
            invalidateCache();
            scheduleReseed();
        });
        document.addEventListener('focusin', onFocusIn, true);
        document.addEventListener('focusout', onFocusOut, true);
        // A hash route change means the single-page app is about to re-render:
        // re-anchor the focus and adopt late content instead of leaving it on
        // header chrome.
        window.addEventListener('hashchange', onRouteChange);
        window.addEventListener('popstate', onRouteChange);
        if (typeof MutationObserver === 'function') {
            const previewText = '.tg-hero-title,.tg-hero-subtitle,.tg-hero-kicker,.tg-hero-overview,.tg-hero-ordinal,.tg-rail-counter';
            const previewOnly = record => {
                const images = record.target.classList?.contains('tg-hero-images');
                if (!images && !record.target.matches?.(previewText)) return false;
                for (const nodes of [record.addedNodes, record.removedNodes])
                    for (const node of nodes)
                        if (node.nodeType !== 3 && !(images && node.tagName === 'IMG' && !node.matches(FOCUSABLE_SELECTOR))) return false;
                return true;
            };
            observer = new MutationObserver(records => {
                // Replacing preview copy and artwork moves rectangles but adds no remote stops.
                if (records.length && records.every(previewOnly)) { invalidateRects(); return; }
                invalidateCache(); scheduleReseed(); warmCandidates();
            });
            observer.observe(document.documentElement, { childList: true, subtree: true });
            // Watching <html>/<body> class flips to follow the drawer was tried and
            // reverted: Emby toggles those classes constantly while it boots, and our
            // handler forces layout on each one, which stalled the document load. The
            // drawer state is synced from presses and route changes instead.
        }
        // Capture phase so scrolling inside any container counts, and passive so the
        // listener can never make the page wait on us.
        document.addEventListener('scroll', invalidateRects, { capture: true, passive: true });
        // A click can open or close the drawer on its own (its close button, its
        // backdrop, a menu entry), and none of those pass through key(). Re-sync
        // shortly after any click so the class can never describe a drawer state that
        // is no longer true: a stale `tgs-tv-drawer-open` is exactly what kept the old
        // content-shift rules applied to pages whose drawer had already closed.
        document.addEventListener('click', () => {
            if (!active || suspended)
                return;
            setTimeout(syncDrawerState, 260);
        }, true);
        window.addEventListener('resize', () => { invalidateCache(); scheduleReseed(); });
    };

    const startOnce = () => {
        // Android TV builds set jmpInfo.tv; every other client stays untouched.
        if (!window.jmpInfo?.tv)
            return false;
        active = true;
        editing = false;
        attach();
        focusFirst();
        return true;
    };

    let startPromise = null;
    const start = () => {
        if (!startPromise)
            startPromise = Promise.resolve().then(startOnce);
        return startPromise;
    };

    if (document.readyState === 'loading')
        document.addEventListener('DOMContentLoaded', start, { once: true });
    else
        start();

    return {
        start,
        key,
        activate,
        move,
        handleBack,
        focusFirst,
        syncDetailDrawer: () => { invalidateCache(); syncDrawerState(); },
        focusDetailAction: button => {
            if (!active || suspended || !button?.closest('.mainDetailButtons') || !usable(button) || overlayScope()) return false;
            return focusElement(button,visibleBand());
        },
        inputRevision: () => inputRevision,
        restoreCover: card => {
            if (!active || suspended || !card?.matches('.tg-cover') || !usable(card) || overlayScope()) return;
            restoreStop=null;
            userDriven=true;
            focusElement(card,visibleBand());
            card.scrollIntoView({block:'nearest',inline:'center'});
        },
        reseed,
        suspend,
        resume,
        isActive: () => active,
        isSuspended: () => suspended,
        isEditing: () => editing,
        current: () => current,
        candidates,
        state: () => ({
            active,
            suspended,
            editing,
            focused: current?.className || '',
            candidateCount: candidates().length,
            // The fallback list: every unit, including the small inline links the
            // candidate list prunes. Its size is the number of elements the enumeration
            // walks, which is what the per-press budget is spent on.
            candidateCountAll: candidates(true).length,
            structureDirty,
            geometryDirty,
            rebuildCount,
            lastRebuildMs,
            route: String(location.hash || ''),
            root: isRootRoute(),
            anchored: anchorRect !== null,
            anchorClass,
            routeSettling: Date.now() < routeSettlingUntil,
            // Exposed for the on-device checks: which band the layer is treating as
            // occluded, and which scroller it is scrolling.
            bandTop: headerBandBottom(),
            scroller: scrollerOf(current)?.className || ''
        }),
        focusClass: FOCUS_CLASS,
        focusableSelector: FOCUSABLE_SELECTOR,
        minTargetPx: MIN_TARGET_PX,
        perpendicularPenalty: PERPENDICULAR_PENALTY,
        perpendicularLimitMin: PERPENDICULAR_LIMIT_MIN
    };
})();
