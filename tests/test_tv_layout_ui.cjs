// Real-Chromium check of the Android TV web layer on the Windows QtWebEngine
// host: the ten-foot viewport, the overscan margins that keep content off the
// cropped edges, the focus ring the D-pad layer draws, and the performance
// profile that removes the heavy blur and filter animations.
//
// The fake-DOM suite (android/tests/test_tv_navigation.cjs) covers the focus
// maths; only a real engine can prove the CSS actually applies, so the fixture
// declares the expensive effects itself and this test asserts they are gone.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const withBrowser = require('./community_browser.cjs');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'native', name), 'utf8');
const tvLayoutCss = read('tvLayout.css');
const tvPerformanceCss = read('tvPerformance.css');
const tvPerformanceJs = read('tvPerformance.js');
const tvLayoutJs = read('tvLayout.js');
const tvNavigationJs = read('tvNavigation.js');

const UI_SCALE = 960;
const OVERSCAN = 5;

withBrowser({
    '/': {
        type: 'text/html',
        body: `<!doctype html><html><head><meta charset="utf-8"><style>
 html,body{margin:0;height:100%;background:#141821;color:#f2f2f2;font:14px sans-serif}
 /* The expensive effects the TV profile has to neutralise. */
 body .skinHeader{height:56px;display:flex;align-items:center;background:rgba(13,16,22,.52);
   -webkit-backdrop-filter:blur(12px) saturate(1.3);backdrop-filter:blur(12px) saturate(1.3)}
 body .tigerest-page-enter{animation:tigerestPageEnter 620ms ease both}
 .headerTop{display:flex;gap:8px;padding-left:8px}
 .headerButton{width:44px;min-height:44px}
 .tgs-action{min-height:44px;padding:10px 20px}
 .tg-cover{display:inline-block;width:180px;height:260px;margin:8px;background:#243}
 .card{display:inline-block;width:180px;height:120px;background:#345}
 .cardBox{display:block;width:180px;height:94px;background:#456}
 </style></head><body>
 <header class="skinHeader"><div class="headerTop">
   <button class="headerButton">消息</button><button class="headerButton headerUserButton">用户</button>
 </div></header>
 <div class="tigerest-page-enter"><button class="tg-cover" id="coverA">A</button><button class="tg-cover" id="coverB">B</button></div>
 <div class="card" id="cardA"><div class="cardBox">卡片</div></div>
 <button class="tgs-action" id="action">操作</button>
 </body></html>`
    },
}, async ({ evaluate }) => {
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    const waitFor = async (expression, label) => {
        for (let i = 0; i < 120; i++) {
            if (await evaluate(expression)) return;
            await delay(50);
        }
        const state = await evaluate(`JSON.stringify({ready:document.readyState,url:location.href,
            jmpInfo:!!window.jmpInfo,tv:window.jmpInfo&&window.jmpInfo.tv,
            layout:typeof window.TigerestTvLayout,nav:typeof window.TigerestTvNav,perf:typeof window.tigerestTvPerformance})`);
        throw new Error('timed out waiting for ' + label + ' :: ' + state);
    };
    // Runtime.evaluate compiles the source as a script, so the module text can be
    // injected verbatim (an indirect eval would also be subject to CSP).
    const run = source => evaluate(source);
    const addStyle = css => evaluate(`(()=>{const s=document.createElement('style');s.textContent=${JSON.stringify(css)};document.head.appendChild(s);})()`);

    // The Windows host already published a bootstrap; switch this page to the TV
    // client's view of the world before the TV modules are injected.
    await waitFor('!!window.jmpInfo', 'the host bootstrap');
    await evaluate(`window.jmpInfo.tv=true;window.jmpInfo.mode='tv';
        window.jmpInfo.settings={...(window.jmpInfo.settings||{}),tv:{uiScale:${UI_SCALE},overscan:${OVERSCAN},animations:'reduced'}};`);

    await run(tvPerformanceJs);
    await addStyle(tvLayoutCss);
    await addStyle(tvPerformanceCss);
    await run(tvLayoutJs);
    await run(tvNavigationJs);
    await waitFor('!!window.TigerestTvLayout && !!window.TigerestTvNav && !!window.tigerestTvPerformance', 'the TV modules');

    assert.equal(await evaluate('window.TigerestTvLayout.isActive()'), true, 'the layout layer activates on the TV bootstrap');
    assert.equal(await evaluate('window.TigerestTvNav.isActive()'), true, 'the focus layer activates on the TV bootstrap');
    assert.equal(await evaluate('document.documentElement.classList.contains("tgs-tv")'), true, 'the TV root class is set');
    assert.equal(await evaluate('document.documentElement.classList.contains("tgs-tv-perf")'), true, 'the performance profile is on');

    // --- viewport and overscan ------------------------------------------------
    const viewport = await evaluate(`(()=>{const s=window.TigerestTvLayout.state();
        return {nativeWidth:s.nativeWidth,layoutWidth:s.layoutWidth,meta:s.viewport,innerHeight:window.innerHeight,
                overscanX:getComputedStyle(document.documentElement).getPropertyValue('--tgs-tv-overscan-x').trim(),
                overscanY:getComputedStyle(document.documentElement).getPropertyValue('--tgs-tv-overscan-y').trim()};})()`);
    assert.ok(viewport.nativeWidth > 0, 'the fixture has a measurable viewport');
    assert.equal(viewport.layoutWidth, Math.min(viewport.nativeWidth, UI_SCALE), 'the layout width follows the scale setting and never widens the viewport');
    assert.match(viewport.meta, new RegExp('width=' + viewport.layoutWidth), 'the viewport meta carries the ten-foot width');
    assert.equal(viewport.overscanX, Math.round(viewport.layoutWidth * OVERSCAN / 100) + 'px', 'the horizontal overscan margin follows the measured width');
    assert.equal(viewport.overscanY, Math.round(viewport.innerHeight * OVERSCAN / 100) + 'px', 'the vertical overscan margin follows the measured height');

    const headerPadding = await evaluate(`parseFloat(getComputedStyle(document.querySelector('.headerTop')).paddingLeft)`);
    assert.ok(headerPadding >= Math.round(viewport.layoutWidth * OVERSCAN / 100),
        `the header clears the cropped edge (padding ${headerPadding}px)`);

    // --- ten-foot sizing ------------------------------------------------------
    const sizes = await evaluate(`(()=>({headerButton:parseFloat(getComputedStyle(document.querySelector('.headerButton')).minHeight),
        action:parseFloat(getComputedStyle(document.querySelector('.tgs-action')).minHeight)}))()`);
    assert.equal(sizes.headerButton, 64, 'header controls use the larger TV target');
    assert.equal(sizes.action, 56, 'plugin actions use the larger TV target');

    // --- performance profile --------------------------------------------------
    // The fixture declares a 12px backdrop blur and a page-enter animation; the TV
    // profile must remove both, and removing the profile class must bring them back.
    const blurWithProfile = await evaluate(`getComputedStyle(document.querySelector('.skinHeader')).backdropFilter`);
    assert.equal(blurWithProfile, 'none', 'the TV profile removes the backdrop blur');
    const animationWithProfile = await evaluate(`getComputedStyle(document.querySelector('.tigerest-page-enter')).animationName`);
    assert.equal(animationWithProfile, 'none', 'the TV profile removes the filter page transition');
    await evaluate(`document.documentElement.classList.remove('tgs-tv-perf')`);
    const blurWithout = await evaluate(`getComputedStyle(document.querySelector('.skinHeader')).backdropFilter`);
    const animationWithout = await evaluate(`getComputedStyle(document.querySelector('.tigerest-page-enter')).animationName`);
    assert.match(blurWithout, /blur\(12px\)/, 'without the profile the fixture blur applies (the override is what removes it)');
    assert.equal(animationWithout, 'tigerestPageEnter', 'without the profile the fixture animation applies');
    await evaluate(`document.documentElement.classList.add('tgs-tv-perf')`);

    // --- focus highlight and D-pad movement ----------------------------------
    // The highlight is a *lift*, not an outline: measured on the box the old style was
    // `outline: 3px solid #ffbe38` / `box-shadow: 0 0 0 3px #52b54b`, i.e. a coloured
    // rectangle around the poster, which the viewer rejected. What is asserted here is
    // the contract that replaced it: the focus class, no coloured outline, a light 2px
    // hairline and a scale-up on the card, and the ability of the layer to mark a
    // container the page never made focusable.
    await evaluate(`window.TigerestTvNav.focusFirst()`);
    const first = await evaluate(`(()=>{const el=window.TigerestTvNav.current();
        const style=getComputedStyle(el);
        return {id:el.id,ring:el.classList.contains('tgs-tv-focus'),outlineColor:style.outlineColor,
                transform:style.transform,
                ringColor:getComputedStyle(document.documentElement).getPropertyValue('--tgs-focus-ring').trim()};})()`);
    assert.equal(first.id, 'coverA', 'the first cover is the seeded focus');
    assert.equal(first.ring, true, 'the focus class is applied');
    assert.notEqual(first.outlineColor, 'rgb(255, 190, 56)', 'the old yellow outline is gone');
    assert.ok(first.ringColor.length > 0, 'the hairline colour is published as a custom property');
    assert.match(first.transform, /matrix\(1\.06/, 'the focused cover is scaled up');

    assert.equal(await evaluate(`window.TigerestTvNav.key('move','right')`), true, 'the D-pad moves the focus');
    const second = await evaluate(`(()=>{const el=window.TigerestTvNav.current();return {id:el.id,previousStillRinged:document.getElementById('coverA').classList.contains('tgs-tv-focus')};})()`);
    assert.equal(second.id, 'coverB', 'the aligned neighbour takes the focus');
    assert.equal(second.previousStillRinged, false, 'the previous element loses the ring');

    // Emby renders some cards as plain containers: focus() does nothing on those
    // unless the layer makes them focusable first. The seed selector names the inner
    // `.cardBox`, so this also proves the unit normalisation - the class must land on
    // the card, which is what the stylesheet paints.
    await evaluate(`window.TigerestTvNav.focusFirst()`);
    assert.equal(await evaluate(`window.TigerestTvNav.key('move','down')`), true, 'the card row below is reachable');
    const card = await evaluate(`(()=>{const el=window.TigerestTvNav.current();
        const box=el.querySelector('.cardBox')||el;
        const style=getComputedStyle(box);
        return {id:el.id,tabindex:el.getAttribute('tabindex'),ring:el.classList.contains('tgs-tv-focus'),
                boxShadow:style.boxShadow,transform:style.transform};})()`);
    assert.equal(card.id, 'cardA', 'a non-focusable card still takes the focus');
    assert.equal(card.tabindex, '-1', 'the layer makes the container programmatically focusable');
    assert.equal(card.ring, true, 'the container carries the focus class');
    assert.match(card.boxShadow, /rgba\(255, 255, 255/, 'the focused card wears a light hairline, not a coloured box');
    assert.match(card.transform, /matrix\(1\.08/, 'the focused card is lifted');

    // --- back handling --------------------------------------------------------
    assert.equal(await evaluate(`window.TigerestTvNav.handleBack()`), false, 'nothing to close on a plain page');

    console.log(JSON.stringify({
        passed: true,
        nativeWidth: viewport.nativeWidth,
        layoutWidth: viewport.layoutWidth,
        overscan: { x: viewport.overscanX, y: viewport.overscanY },
        focusRing: first.ringColor,
        productionWrites: 0
    }));
}).catch(error => { console.error(error); process.exitCode = 1; });
