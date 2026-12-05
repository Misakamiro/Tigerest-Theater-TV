// Android TV layout: a deterministic ten-foot viewport and the overscan margins
// the TV panel crops away.
//
// Android TV reports an xhdpi-class density, so a 1080p panel often yields a
// 960x540 CSS viewport. Emby's own pixel sizes are tuned for a desk, which is
// too small at three metres. Narrowing the layout viewport (never widening it)
// makes the same CSS pixel sizes render physically larger while keeping the page
// on its desktop breakpoints.
//
// Inert outside TV mode: only the Android TV build sets window.jmpInfo.tv.
window.TigerestTvLayout = (() => {
    const TV_CLASS = 'tgs-tv';
    const UI_SCALE_PRESETS = [960, 1280, 1600, 1920];
    const DEFAULT_LAYOUT_WIDTH = 1280;
    // Below this width Emby leaves its desktop layout, so the ten-foot sizing
    // stops being useful. Never widen the viewport to reach it.
    const MIN_LAYOUT_WIDTH = 840;
    const DEFAULT_OVERSCAN_PERCENT = 5;
    const MAX_OVERSCAN_PERCENT = 10;
    const RESIZE_SETTLE_MS = 420;

    let active = false;
    let nativeWidth = 0;
    let layoutWidth = 0;
    let settleTimer = null;
    let headerObserver = null;

    const settings = () => window.jmpInfo?.settings?.tv || {};

    const layoutTarget = () => {
        const configured = Number(settings().uiScale);
        return UI_SCALE_PRESETS.includes(configured) ? configured : DEFAULT_LAYOUT_WIDTH;
    };

    const overscanPercent = () => {
        const configured = Number(window.tigerestWindowMetrics?.tvOverscan ?? settings().overscan);
        if (!Number.isFinite(configured) || configured < 0 || configured > MAX_OVERSCAN_PERCENT)
            return DEFAULT_OVERSCAN_PERCENT;
        return configured;
    };

    const viewportMeta = () => {
        let meta = document.querySelector('meta[name="viewport"]');
        if (!meta) {
            meta = document.createElement('meta');
            meta.setAttribute('name', 'viewport');
            (document.head || document.documentElement)?.appendChild(meta);
        }
        return meta;
    };

    const applyViewport = () => {
        if (!nativeWidth)
            nativeWidth = Math.round(window.innerWidth || 0);
        if (nativeWidth <= 0)
            return;
        // Lower bound only applies while it stays inside the real viewport.
        layoutWidth = Math.min(nativeWidth, Math.max(layoutTarget(), MIN_LAYOUT_WIDTH));
        const meta = viewportMeta();
        const content = `width=${layoutWidth},viewport-fit=cover`;
        if (meta.getAttribute('content') !== content)
            meta.setAttribute('content', content);
    };

    // Overscan is a fraction of the physical screen, so convert it to pixels
    // here: CSS padding percentages resolve against the inline size, which would
    // make the vertical margin far too large on a 16:9 panel.
    const applyOverscan = () => {
        const percent = overscanPercent();
        const width = layoutWidth || Math.round(window.innerWidth || 0);
        const height = Math.round(window.innerHeight || 0);
        const horizontal = Math.round(width * percent / 100);
        const vertical = Math.round(height * percent / 100);
        const style = document.documentElement.style;
        style.setProperty('--tgs-tv-overscan-x', horizontal + 'px');
        style.setProperty('--tgs-tv-overscan-y', vertical + 'px');
        style.setProperty('--tgs-tv-overscan-percent', percent + '%');
        return { percent, horizontal, vertical };
    };

    const publish = () => {
        const metrics = {
            nativeWidth,
            layoutWidth,
            target: layoutTarget(),
            devicePixelRatio: window.devicePixelRatio || 1,
            viewportWidth: Math.round(window.innerWidth || 0),
            viewportHeight: Math.round(window.innerHeight || 0)
        };
        const existing = window.tigerestWindowMetrics;
        if (existing && typeof existing === 'object')
            existing.tv = metrics;
        else
            window.tigerestWindowMetrics = { tv: metrics };
        return metrics;
    };

    // Emby positions its slide-out drawer from the top of the window, which on this
    // build leaves the drawer's first rows underneath the header - the viewer sees
    // the first library entry half-covered. Publish the measured header height so
    // the stylesheet can start the drawer below it.
    //
    // The header is hidden entirely on the home gallery and re-created on other
    // routes, so the height is re-measured whenever it changes rather than once at
    // startup (measured: 0px on the home route, 88px on a library route).
    let observedHeader = null;
    const watchHeader = header => {
        if (observedHeader === header)
            return;
        headerObserver?.disconnect?.();
        observedHeader = header;
        if (!header || typeof ResizeObserver !== 'function')
            return;
        headerObserver = new ResizeObserver(() => applyHeaderHeight());
        headerObserver.observe(header);
    };

    const applyHeaderHeight = () => {
        const header = document.querySelector?.('.skinHeader');
        const style = document.documentElement.style;
        watchHeader(header);
        if (!header || typeof header.getBoundingClientRect !== 'function') {
            style.setProperty('--tgs-tv-header-h', '0px');
            return 0;
        }
        const rect = header.getBoundingClientRect();
        const height = Math.max(0, Math.round(rect.height));
        style.setProperty('--tgs-tv-header-h', height + 'px');
        return height;
    };

    const apply = () => {
        if (!active)
            return null;
        applyViewport();
        const overscan = applyOverscan();
        const headerHeight = applyHeaderHeight();
        const metrics = publish();
        return { layoutWidth, overscan, headerHeight, metrics };
    };

    const scheduleApply = () => {
        if (!active)
            return;
        if (settleTimer !== null)
            clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
            settleTimer = null;
            apply();
        }, RESIZE_SETTLE_MS);
    };

    const startOnce = () => {
        // Only the Android TV build sets this flag.
        if (!window.jmpInfo?.tv)
            return false;
        active = true;
        document.documentElement.classList.add(TV_CLASS);
        apply();
        window.addEventListener('resize', scheduleApply);
        // The header appears, disappears and is re-created across routes, so the
        // measured height has to follow the route rather than startup.
        window.addEventListener('hashchange', scheduleApply);
        window.addEventListener('popstate', scheduleApply);
        // The native host republishes window metrics after configuration changes
        // and overwrites the object we annotate, so re-annotate on that event.
        window.addEventListener('tigerest-window-changed', scheduleApply);
        return true;
    };

    let startPromise = null;
    const start = () => {
        if (!startPromise)
            startPromise = Promise.resolve().then(startOnce);
        return startPromise;
    };

    // Apply as early as possible so the viewport is already correct for the first
    // paint, then once more after parsing: the viewport meta needs a parent and
    // the head may not exist yet at document-start.
    start();
    if (document.readyState === 'loading')
        document.addEventListener('DOMContentLoaded', () => { start().then(apply); }, { once: true });
    else if (document.readyState !== 'complete')
        window.addEventListener('load', apply, { once: true });

    return {
        start,
        apply,
        isActive: () => active,
        layoutWidth: () => layoutWidth,
        nativeWidth: () => nativeWidth,
        state: () => ({
            active,
            nativeWidth,
            layoutWidth,
            target: layoutTarget(),
            overscanPercent: overscanPercent(),
            viewport: (document.querySelector('meta[name="viewport"]') || {}).content || ''
        }),
        tvClass: TV_CLASS,
        minLayoutWidth: MIN_LAYOUT_WIDTH,
        defaultLayoutWidth: DEFAULT_LAYOUT_WIDTH,
        defaultOverscanPercent: DEFAULT_OVERSCAN_PERCENT
    };
})();
