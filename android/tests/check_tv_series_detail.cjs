const assert = require('node:assert/strict');
const {connect, run, delay} = require('./cdp.cjs');

// Start on a populated series detail, with the play/resume action focused.
// Only DPAD_DOWN and DPAD_RIGHT are sent; this check never starts playback.
(async () => {
    const pkg = 'top.tigerest.theater.tvnext.debug';
    const port = Number(run('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + run('shell', 'pidof', pkg)));
    let c;
    try {
        c = await connect(pkg, port);
        const snapshot = () => c.evaluate(`(() => {
            const host = [...document.querySelectorAll('.view-item-item')].find(e => e.offsetWidth);
            const box = e => { const r = e.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height}; };
            const panel = host.querySelector('.tgs-episode-seasons'), season = panel.querySelector('.tgs-episode-season');
            const buttons = [...season.querySelectorAll('.tgs-episode')], current = host.querySelector('.tgs-tv-focus');
            return {width:innerWidth,height:innerHeight,title:host.querySelector('.itemName-primary').innerText,
                poster:box(host.querySelector('.detailImageContainer-main .cardImage')), season:box(season),
                nativeRows:[...host.querySelectorAll('.seriesItemsSection')].filter(e=>e.offsetWidth).length,
                episodes:buttons.length, stills:buttons.slice(0,4).map(b=>box(b.querySelector('.tgs-episode-still'))),
                focus:current?.className,index:buttons.indexOf(current),rings:[...document.querySelectorAll('.tgs-tv-focus')].filter(e=>e.offsetWidth).length,
                info:box(season.querySelector('.tgs-episode-info')), overviewMatches:!!current?.matches('.tgs-episode') &&
                    current.querySelector('.tgs-episode-summary').textContent===season.querySelector('.tgs-episode-info p').textContent};
        })()`);
        const start = await snapshot();
        console.log(JSON.stringify(start));
        assert.ok(start.poster.w >= start.width * .125 && start.poster.w <= start.width * .16, 'poster matches the approved proportions');
        assert.ok(Math.abs(start.poster.h / start.poster.w - 1.5) < .04);
        assert.equal(start.nativeRows, 0, 'one season list, not two');
        assert.match(start.focus, /btnResume|btnPlay\b/);
        assert.equal(start.rings, 1);
        assert.ok(start.episodes >= 4 && start.stills.every(r => r.y + r.h <= start.height && r.x >= 0 && r.x+r.w <= start.width));
        let s = start;
        for (let i=0; i<4 && s.index<0; i++) {
            run('shell','input','keyevent','20'); await delay(300); s = await snapshot();
        }
        assert.equal(s.index, 0, 'down enters the first episode');
        run('shell','input','keyevent','22'); await delay(300);
        s = await snapshot(); console.log(JSON.stringify(s));
        assert.equal(s.index, 1); assert.equal(s.rings, 1); assert.ok(s.overviewMatches);
        assert.ok(s.info.y >= 0 && s.info.y+s.info.h <= s.height, 'focused episode overview is visible');
    } finally { c?.close(); run('forward','--remove','tcp:'+port); }
})().catch(error=>{ console.error(error.message); process.exitCode=1; });
