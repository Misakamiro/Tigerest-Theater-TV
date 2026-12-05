// Run on the signed-in TV home. Capture only the known episode, with HDMI muted.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {connect, run, delay, adb, serial} = require('./cdp.cjs');
const pkg = 'top.tigerest.theater.tvnext.debug';
const [dir, reference] = process.argv.slice(2);
const native = process.argv.includes('--native');
const endurance = process.argv.includes('--round-trips');
function memory() {
    const pid = run('shell','pidof',pkg);
    const services = run('shell','dumpsys','activity','services',pkg);
    const renderers = [...new Set([...services.matchAll(/isolatedProc=ProcessRecord\{\S+ (\d+):[^:\n]*webview:sandboxed/g)].map(m=>m[1]))];
    assert.ok(renderers.length, 'no associated WebView renderer');
    function sample(pid) {
        const info=run('shell','dumpsys','meminfo',pid);
        const total=info.match(/TOTAL PSS:\s*(\d+)/);
        assert.ok(total,'missing PSS for '+pid);
        return {pid:Number(pid),pssKB:Number(total[1]),glKB:Number(info.match(/^\s*GL mtrack\s+(\d+)/m)?.[1]||0)};
    }
    return {main:sample(pid),renderers:renderers.map(sample)};
}
function nativeTree() {
    run('shell','uiautomator','dump','/data/local/tmp/tigerest-native-test.xml');
    return run('exec-out','cat','/data/local/tmp/tigerest-native-test.xml');
}
const pixels = f => execFileSync('ffmpeg', ['-v','error','-i',f,'-vf','scale=128:72,crop=96:32:16:18','-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
const difference = (a,b) => a.reduce((sum,x,i)=>sum+Math.abs(x-b[i]),0)/a.length;
function muted() {
    const music = run('shell','dumpsys','audio').match(/^- STREAM_MUSIC:[\s\S]*?(?=^- STREAM_|\n\s*\n)/m)?.[0] || '';
    for (const guard of [/^\s*Muted: true\s*$/m,/^\s*Devices: hdmi\s*$/m,/^\s*streamVolume:\s*0\s*$/m,/\(hdmi\): 0(?:,|\s|$)/]) assert.ok(guard.test(music),'HDMI mute required');
}
async function wait(fn,label) {
    for (let i=0;i<80;i++) { const v=await fn(); if (v) return v; await delay(200); }
    throw Error(label);
}
async function main() {
    const original = pixels(reference);
    fs.mkdirSync(dir);
    const port = run('forward','tcp:0','localabstract:webview_devtools_remote_'+run('shell','pidof',pkg));
    let c, started=false, bookmark; const results=[];
    const memoryRun={rows:[]};
    try {
        c=await connect(pkg,+port); const ev=c.evaluate;
        const state=()=>ev(`Promise.all([api.system.debugInformation(),api.player.mpvDiagnostics(),api.player.getPosition(),api.player.getWebPlaylist(),api.player.getCurrentWebPlaylistItemId()]).then(([s,d,time,q,k])=>({visible:s.videoVisible,controls:s.controlsVisible,paused:s.paused,time,id:q.find(x=>x.PlaylistItemId===k)?.Id,width:d.sourceWidth,height:d.sourceHeight,hw:d.hwdec,vo:d.currentVo,audio:d.audioTrack}))`);
        const shot = name => {
            const file=path.join(dir,name+'.png');
            fs.writeFileSync(file,execFileSync(adb,['-s',serial,'exec-out','screencap','-p'],{maxBuffer:24e6}));
            return pixels(file);
        };
        const key = n => {
            assert.ok(run('shell','dumpsys','activity','activities').split('\n').some(s=>s.includes('mResumedActivity:')&&s.includes(pkg+'/')));
            run('shell','input','keyevent',String(n));
        };
        assert.ok(!(await state()).visible);
        if (await ev("location.hash.startsWith('#!/item')")) key(4);
        await wait(()=>ev("location.hash.startsWith('#!/home') && !!TigerestHomeMotion.gallery?.cards?.length"),'home not ready');
        const item=await ev(`(async()=>{const g=TigerestHomeMotion.gallery;
            const i=g.cards.findIndex(x=>x.item.Name==='学生会也有洞！'&&x.resumeItem?.IndexNumber===8);
            if (!g.active || g.order!=='resume' || i<0) return null;
            const ep=await g.api.getItem(g.api.getCurrentUserId(),g.cards[i].resumeItem.Id);
            return {id:ep.Id,name:g.cards[i].item.Name,ms:Math.round(ep.UserData.PlaybackPositionTicks/10000)};})()`);
        assert.ok(item?.ms>0,'missing episode 8 bookmark'); bookmark=item.ms;
        const id=JSON.stringify(String(item.id));
        const cover=`TigerestHomeMotion.gallery.coverList.children[TigerestHomeMotion.gallery.cards.findIndex(x=>String(x.resumeItem?.Id)===${id})]`;
        const episode=`[...document.querySelectorAll('.tgs-episode')].find(b=>b.offsetWidth&&b.dataset.episodeId===${id})`;
        if(endurance){assert.ok(native);memoryRun.initial=memory();}
        let iteration=0;
        for(const route of endurance?Array(10).fill('detail-episode'):['home-resume','detail-episode']) {
            iteration++;
            const home=route==='home-resume';
            if (!native) {
                await ev(`${cover}.focus()`);
                await wait(()=>ev(`TigerestHomeMotion.gallery.title.textContent===${JSON.stringify(item.name)}`),'preview mismatch');
            } else {
                const isCover=()=>nativeTree().includes(`content-desc="${item.name}" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="true"`);
                for(let move=0;move<42&&!isCover();move++){
                    const tree=nativeTree();
                    const focused=tree.match(/content-desc="([^"]*)" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="true"/)?.[1];
                    const delta=await ev(`(()=>{const cards=TigerestHomeMotion.gallery.cards;const from=cards.findIndex(x=>x.item.Name===${JSON.stringify(focused||'')});return from<0?1:cards.findIndex(x=>x.item.Name===${JSON.stringify(item.name)})-from;})()`);
                    key(delta<0?21:22);
                }
                assert.ok(isCover(),'start on native resume cover');
            }
            if (!home) {
                if(native){
                    const pos=await ev(`(async()=>{const g=TigerestHomeMotion.gallery,l=g.selectedLibrary,id=g.cards.find(x=>x.item.Name===${JSON.stringify(item.name)}).item.Id;
                        const query={ParentId:l.Id,Recursive:true,IncludeItemTypes:'Series,Movie,Video',SortBy:'SortName',SortOrder:'Ascending',Limit:100,EnableImages:false};
                        for(let offset=0;;){const r=await g.api.getItems(g.api.getCurrentUserId(),{...query,StartIndex:offset});
                        const i=r.Items.findIndex(x=>x.Id===id);if(i>=0)return offset+i;offset+=r.Items.length;if(!r.Items.length||offset>=r.TotalRecordCount)return -1;}})()`);
                    assert.ok(pos>=0);
                    const homeIndex=await ev(`TigerestHomeMotion.gallery.cards.findIndex(x=>x.item.Name===${JSON.stringify(item.name)})`);
                    for(let n=0;n<=homeIndex;n++)key(21);
                    key(23);
                    await wait(()=>nativeTree().includes('部作品'),'native grid');
                    for(let guard=0;guard<60;guard++){
                        const m=nativeTree().match(/text="(\d+)\s*\/\s*\d+\s*部作品"/);assert.ok(m,'grid position');
                        const diff=pos-(Number(m[1])-1);if(!diff)break;
                        const keys=Math.abs(diff)>=5?Array(Math.min(6,Math.floor(Math.abs(diff)/5))).fill(diff>0?20:19):Array(Math.abs(diff)).fill(diff>0?22:21);
                        run('shell','input','keyevent',...keys.map(String));await delay(160);
                    }
                    assert.ok(nativeTree().match(new RegExp(`text="${pos+1}\\s*/`)),'native target selected');key(23);
                }else await ev('TigerestHomeMotion.gallery.hero.click()');
                await wait(()=>ev(`!!(${episode})`),'episode not ready');
                const selected=()=>ev('TigerestTvNav.current()?.dataset.episodeId');
                for (let i=0;i<6 && !await selected();i++) {key(20);await delay(250);}
                for (let i=0;i<16 && String(await selected())!==String(item.id);i++) {
                    const direction=await ev(`(()=>{const a=TigerestTvNav.current(),b=${episode};if(!a?.matches('.tgs-episode')||a.parentNode!==b?.parentNode)return 0;return a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING?22:21})()`);
                    assert.ok(direction,'target episode not in current rail');key(direction);await delay(200);
                }
            }
            if(!native||!home)assert.ok(await ev(`TigerestTvNav.current()===(${home?cover:episode})`),'unexpected focus before OK');
            muted(); started=true;
            key(23);
            const first=await wait(async()=>{const s=await state();return s.visible && s.width && s.id===item.id && s.time>0 && s;},'episode did not start');
            if(Math.abs(first.time-bookmark)>=8500){
                const observed=[first.time];
                for(let i=0;i<10;i++){await delay(200);observed.push((await state()).time);}
                fs.writeFileSync(path.join(dir,'bookmark-mismatch.json'),JSON.stringify({route,bookmark,observed},null,2));
                assert.fail(`wrong initial bookmark: expected ${bookmark}, observed ${observed.join(',')}`);
            }
            if(endurance){
                await wait(async()=>{const s=await state();return s.id===item.id&&s.time>first.time+800;},'no playback progress');
                await ev('api.player.pause()');await ev(`api.player.seekTo(${bookmark})`);await delay(600);
                if((await state()).controls){key(4);await wait(async()=>!(await state()).controls,'hide controls');}
                key(4);await wait(async()=>!(await state()).visible,'exit player');started=false;
                await wait(()=>ev(`TigerestTvNav.current()===(${episode})`),'return to episode');
                key(4);await wait(()=>nativeTree().includes('部作品'),'return to grid');
                key(4);await wait(()=>nativeTree().includes('我的媒体'),'return to native home');
                await delay(1200);
                memoryRun.rows.push({round:iteration,...memory()});
                fs.writeFileSync(path.join(dir,'memory.json'),JSON.stringify(memoryRun,null,2));
                console.log('native round',iteration, memoryRun.rows.at(-1).main.pssKB);
                continue;
            }
            await wait(async()=>!(await state()).controls,'controls not hidden');
            await ev('api.player.pause()'); await ev('api.player.seekTo(605000)'); await delay(1900);
            const held=await state();assert.ok(held.paused && Math.abs(held.time-605000)<150);
            const referenceError=difference(original,shot(route+'-reference'));
            assert.ok(referenceError<24,'composited frame differs from source: '+referenceError);
            muted(); await ev('api.player.play()');await delay(900);
            const a=shot(route+'-moving-a');await delay(1200);const b=shot(route+'-moving-b');
            const movingDifference=difference(a,b);
            assert.ok((await state()).time>605900 && movingDifference>1,'no moving image');
            await ev('api.player.pause()');await ev(`api.player.seekTo(${bookmark})`);await delay(600);
            if ((await state()).controls) {key(4);await wait(async()=>!(await state()).controls,'controls did not close');}
            key(4);await wait(async()=>!(await state()).visible,'exit failed');started=false;
            const correctFocus=()=>native&&home?nativeTree().includes(`content-desc="${item.name}" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="true"`):ev(`TigerestTvNav.current()===(${home?cover:episode})`);
            const row={route,muted:true,hw:first.hw,vo:first.vo,width:first.width,height:first.height,audio:first.audio,referenceError,movingDifference,returned:false};
            results.push(row);await wait(correctFocus,'wrong return focus');row.returned=true;console.log(row);
        }
        if(endurance){await delay(60000);memoryRun.idle60s=memory();fs.writeFileSync(path.join(dir,'memory.json'),JSON.stringify(memoryRun,null,2));}
    } finally {
        try {
            if(c && started) {
                try {await c.evaluate('api.player.pause()');await c.evaluate(`api.player.seekTo(${bookmark})`);await delay(600);}
                finally {await c.evaluate('api.player.stop()');}
            }
        } finally {
            fs.writeFileSync(path.join(dir,'results.json'),JSON.stringify(results,null,2));
            c?.close();run('forward','--remove','tcp:'+port);
        }
    }
}
main().catch(e=>{console.error(e.message.split('\n')[0].replace(/https?:\/\/\S+/g,'[redacted]'));process.exitCode=1;});
