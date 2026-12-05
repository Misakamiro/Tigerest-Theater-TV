// Performance profile shared by the injected scripts.
//
// The Android TV client runs on a low-power SoC (Amlogic S905X4: 4x Cortex-A55
// plus a Mali-G31 MP2) where full-screen blur and filter animations compete with
// video decoding for the same GPU. `tigerestReducedMotion()` therefore reports
// true for TV builds unless the user explicitly selects the full animation set,
// and the code paths that already honoured `prefers-reduced-motion` inherit it.
//
// Defined unconditionally so the Windows and phone clients are unaffected: it
// only reports true when the page was loaded by the Android TV build.
window.tigerestReducedMotion = () => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
        return true;
    const info = window.jmpInfo;
    if (info?.tv !== true)
        return false;
    // "full" is the only value that keeps the desktop animation set on TV.
    return info?.settings?.tv?.animations !== 'full';
};

// True when the TV profile (reduced motion plus the TV performance stylesheet)
// is driving the page. Used for diagnostics.
window.tigerestTvPerformance = () => window.jmpInfo?.tv === true && window.tigerestReducedMotion();

// Gate the TV performance stylesheet. Applying it at document-start keeps the
// blur from ever being composited; the class is what native/tvPerformance.css
// keys on, so selecting the full animation set removes these overrides.
(() => {
    if (window.jmpInfo?.tv !== true)
        return;
    const apply = () => {
        const root = document.documentElement;
        if (!root)
            return;
        root.classList.toggle('tgs-tv-perf', window.tigerestReducedMotion());
    };
    apply();
    document.addEventListener('DOMContentLoaded', apply, { once: true });
})();
