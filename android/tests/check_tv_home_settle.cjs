const assert = require('node:assert/strict');
const {connect, run, delay} = require('./cdp.cjs');
const fs = require('node:fs');
const pkg = 'top.tigerest.theater.tvnext.debug';
(async () => {
    const port = run('forward','tcp:0','localabstract:webview_devtools_remote_' + run('shell','pidof',pkg));
    let c;
    try {
        c = await connect(pkg,Number(port));
        // Leave the initial autofocus phase as a viewer would before traversing the rail.
        run('shell','input','keyevent','22');
        await delay(450);
        const go = i => c.evaluate(`document.querySelectorAll('.tg-cover')[${i}].focus()`);
        await go(0);
        await delay(700);
        const before = await c.evaluate(`document.querySelector('.tg-ready .tg-hero-title').textContent`);
        const trace = await c.evaluate(`(() => {
            const cards = document.querySelectorAll('.tg-cover'), title = document.querySelector('.tg-ready .tg-hero-title');
            const samples = [];
            for(const i of [1,2,3]) {
                const start=performance.now();
                cards[i].focus();
                samples.push({index:i,focused:document.activeElement===cards[i],title:title.textContent,ms:performance.now()-start});
            }
            return samples;
        })()`);
        await delay(800);
        const settled = await c.evaluate(`document.querySelector('.tg-ready .tg-hero-title').textContent===document.querySelectorAll('.tg-cover-name')[3].textContent`);
        const previewScans = await c.evaluate(`(async()=>{
            const nav=TigerestTvNav, gallery=TigerestHomeMotion.gallery, query=document.querySelectorAll;
            let scans=0;
            document.querySelectorAll=function(selector){
                if(selector===nav.focusableSelector)scans++;
                return query.call(this,selector);
            };
            try {
                const results=[];
                for(const index of [2,3,2,3,2]){
                    scans=0;
                    gallery.coverList.children[index].focus();
                    for(let i=0;i<50 && gallery.index!==index;i++)await new Promise(r=>setTimeout(r,50));
                    if(gallery.index!==index)throw Error('preview did not settle');
                    await new Promise(r=>setTimeout(r,80));
                    results.push(scans);
                }
                const probe=document.createElement('button');
                probe.textContent='test';gallery.stage.appendChild(probe);
                try {
                    await new Promise(r=>setTimeout(r,80));
                    if(!nav.candidates(true).includes(probe))throw Error('new control not reachable');
                } finally {probe.remove();}
                return results;
            } finally {document.querySelectorAll=query;}
        })()`);
        console.log('previewScans', JSON.stringify(previewScans));
        const rounds=[];
        for(let round=0;round<3;round++) {
            await go(2);
            await delay(600);
            await c.evaluate(`(()=>{window.__tvFrameProbe=[];const nav=TigerestTvNav, key=nav.key;
                window.__endTvFrameProbe=()=>{nav.key=key;};nav.key=function(...args){
                    const before=document.activeElement,start=performance.now(),r=key.apply(this,args);
                    const after=document.activeElement;if(before!==after)requestAnimationFrame(()=>window.__tvFrameProbe.push(performance.now()-start));return r;};})()`);
            try {
                run('shell','dumpsys','gfxinfo',pkg,'reset');
                for(let i=0;i<10;i++) {run('shell','input','keyevent',i<5?'22':'21');await delay(160);}
                await delay(600);
                const gfx=run('shell','dumpsys','gfxinfo',pkg);
                rounds.push({jsToNextRafMs:await c.evaluate('window.__tvFrameProbe'), frames:/Total frames rendered: (.*)/.exec(gfx)?.[1], jank:/Janky frames: (.*)/.exec(gfx)?.[1]});
            } finally {await c.evaluate('window.__endTvFrameProbe()');}
        }
        console.log('immediatePreviewChanges',trace.filter(s=>s.title!==before).length,'settled',settled,'rounds',JSON.stringify(rounds));
        if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify({trace,before,settled,previewScans,rounds},null,2));
        assert.ok(previewScans.every(n=>n===0),'preview-only changes must not enumerate all focusable elements');
        assert.ok(trace.every(s=>s.focused && s.title===before),'rapid focus should leave the previous preview intact');
        assert.ok(settled,'only the final card should become the preview');
    } finally {c?.close();run('forward','--remove','tcp:'+port);}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
