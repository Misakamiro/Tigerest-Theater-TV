// Capture app-process PSS after returning to the same home view each round.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {adb,serial,connect,run,delay} = require('./cdp.cjs');
const pkg = 'top.tigerest.theater.tvnext.debug';
const dir = process.argv[2];
const key = n => {
    assert.ok(run('shell','dumpsys','activity','activities').split('\n').some(line=>line.includes('mResumedActivity:') && line.includes(pkg+'/')),'player is not foreground');
    run('shell','input','keyevent',String(n));
};
function assertMuted() {
    const music = run('shell','dumpsys','audio').match(/^- STREAM_MUSIC:[\s\S]*?(?=^- STREAM_|\n\s*\n)/m)?.[0] || '';
    for (const re of [/^\s*Muted: true\s*$/m,/^\s*Devices: hdmi\s*$/m,/^\s*streamVolume:\s*0\s*$/m,/\(hdmi\): 0(?:,|\s|$)/]) assert.match(music,re);
}
async function poll(fn, label) { for(let i=0;i<100;i++){const v=await fn();if(v)return v;await delay(180);} throw Error(label); }
async function main() {
    const forward=run('forward','tcp:0','localabstract:webview_devtools_remote_'+run('shell','pidof',pkg));
    let c, started=false; const rows=[];
    try {
        c=await connect(pkg,Number(forward)); const ev=c.evaluate;
        const home=()=>ev(`location.hash.startsWith('#!/home') && !!TigerestHomeMotion.gallery?.coverList?.firstElementChild?.offsetWidth`);
        const goHome=async()=>{
            const hash=await ev('location.hash');
            if(!hash.startsWith('#!/home')) {assert.ok(hash.startsWith('#!/item'),'unexpected return route');key(4);}
            await poll(home,'home not ready');
        };
        const state=()=>ev(`Promise.all([api.system.debugInformation(),api.player.mpvDiagnostics(),api.player.getPosition(),api.player.getCurrentWebPlaylistItemId(),api.player.getWebPlaylist()]).then(([s,d,ms,k,q])=>({visible:s.videoVisible,controls:s.controlsVisible,id:q.find(x=>x.PlaylistItemId===k)?.Id,width:d.sourceWidth,hw:d.hwdec,ms}))`);
        assert.ok(!(await state()).visible,'start with playback stopped');
        await poll(()=>ev(`/^#!\\/(?:home|item)/.test(location.hash)`),'initial route not ready'); await goHome();
        const pss=()=>{const m=run('shell','dumpsys','meminfo',pkg); const value=/TOTAL PSS:\s*(\d+)/.exec(m)||/^\s*TOTAL\s+(\d+)/m.exec(m);assert.ok(value,'missing PSS');return +value[1];};
        const initialPssKB=pss();
        for(let i=0;i<10;i++) {
            const other=i===5;
            const item=await ev(`(async()=>{const g=TigerestHomeMotion.gallery,card=g.cards.find(x=>x.resumeItem?.Id && ${other?'!':''}x.item.Name.includes('学生会也有洞') && x.resumeItem.Type==='Episode');if(!card)return null;const ep=await g.api.getItem(g.api.getCurrentUserId(),card.resumeItem.Id);g.coverList.children[g.cards.indexOf(card)].focus();return {name:card.item.Name,id:ep.Id,ep:ep.IndexNumber,ms:Math.round(ep.UserData.PlaybackPositionTicks/10000)};})()`);
            assert.ok(item?.ms>0,'missing existing episode bookmark');
            await poll(()=>ev(`TigerestHomeMotion.gallery.title.textContent===${JSON.stringify(item.name)}`),'wrong home preview');
            const start=Date.now(); await ev(`TigerestHomeMotion.gallery.hero.click()`);
            const episode=`Array.from(document.querySelectorAll('.tgs-episode')).find(e=>e.offsetWidth && e.dataset.episodeId===${JSON.stringify(String(item.id))})`;
            await poll(()=>ev(`!!(${episode})`),'missing detail episode'); const ready=Date.now();
            const focused=()=>ev(`TigerestTvNav.current()?.dataset?.episodeId || ''`);
            for(let n=0;n<6 && !await focused();n++){key(20);await delay(250);}
            for(let n=0;n<16 && await focused()!==String(item.id);n++){
                const step=await ev(`(()=>{const a=TigerestTvNav.current(),b=${episode};if(!a?.matches('.tgs-episode')||a.parentNode!==b?.parentNode)return 0;return a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING?22:21})()`);
                assert.ok(step,'episode rail unreachable'); key(step);await delay(160);
            }
            assert.equal(await focused(),String(item.id),'remote focus before activation');
            assertMuted(); started=true; const play=Date.now(); key(23);
            const first=await poll(async()=>{const s=await state();return s.visible&&s.id===item.id&&s.width&&s.ms>0?s:null;},'episode did not start');
            const playing=Date.now(); await delay(1200); const moving=await state(); assert.ok(moving.ms>first.ms && moving.id===first.id);
            if(other){await poll(async()=>!(await state()).controls,'controls did not hide');for(let n=0;n<2;n++){fs.writeFileSync(path.join(dir,'control-title-'+n+'.png'),execFileSync(adb,['-s',serial,'exec-out','screencap','-p'],{maxBuffer:24e6}));await delay(650);}}
            await ev(`api.player.pause()`);await ev(`api.player.seekTo(${item.ms})`);await delay(450);
            if((await state()).controls){key(4);await poll(async()=>!(await state()).controls,'controls did not hide');}
            if((await state()).visible) key(4);
            await poll(async()=>!(await state()).visible,'player did not exit');started=false;
            await poll(()=>ev(`TigerestTvNav.current()?.dataset?.episodeId===${JSON.stringify(String(item.id))}`),'focus did not return to episode');
            await goHome(); await delay(1200);
            const row={round:i+1,title:item.name,episode:item.ep,detailMs:ready-start,firstObservedPlaybackMs:playing-play,hw:first.hw,pssKB:pss()}; rows.push(row);
            fs.writeFileSync(path.join(dir,'round-trips.json'),JSON.stringify({initialPssKB,rows},null,2));console.log(JSON.stringify(row));
        }
    } finally {try{if(started && c)await c.evaluate('api.player.stop()');}finally{c?.close();run('forward','--remove','tcp:'+forward);}}
}
main().catch(e=>{console.error(e.message.split('\n')[0].replace(/https?:\/\/\S+/g,'[redacted]'));process.exitCode=1;});
