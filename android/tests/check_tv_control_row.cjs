// Run on the series detail screen with the last episode loaded. Never unmute a sink.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {connect, run, adb, serial, delay} = require('./cdp.cjs');
async function main(directory) {
    const pkg = 'top.tigerest.theater.tvnext.debug';
    const port = run('forward','tcp:0','localabstract:webview_devtools_remote_'+run('shell','pidof',pkg));
    let c, started = false, bookmark;
    const key = code => run('shell','input','keyevent',String(code));
    try {
        c = await connect(pkg,Number(port));
        const ev = c.evaluate;
        const target = `Array.from(document.querySelectorAll('.tgs-episode')).filter(e=>e.offsetWidth)[7]`;
        assert.match(await ev(`document.querySelector('.itemName-primary')?.innerText`), /学生会也有洞/);
        assert.ok(await ev(`!!${target}`));
        bookmark=await ev(`(async()=>{const api=window.ApiClient, id=${target}.dataset.episodeId;const item=await api.getItem(api.getCurrentUserId(),id);return Math.round(item.UserData.PlaybackPositionTicks/10000);})()`);
        assert.ok(Number.isSafeInteger(bookmark)&&bookmark>0,'missing bookmark');
        const music = run('shell','dumpsys','audio').match(/^- STREAM_MUSIC:[\s\S]*?(?=^- STREAM_|\n\s*\n)/m)?.[0] || '';
        for(const re of [/^\s*Muted: true\s*$/m,/^\s*Devices: hdmi\s*$/m,/^\s*streamVolume:\s*0\s*$/m,/\(hdmi\): 0(?:,|\s|$)/]) assert.match(music,re);
        started = true;
        await ev(`${target}.focus()`); key(23);
        for(let i=0;i<80 && !await ev('api.player.mpvDiagnostics().then(d=>d.sourceWidth>0)');i++) await delay(250);
        assert.ok(await ev('api.system.debugInformation().then(s=>s.active && s.videoVisible)'));
        await ev('api.player.pause()'); await ev('api.player.seekTo(605000)'); await delay(1400);
        const info = () => ev('api.system.debugInformation().then(s=>({shown:s.controlsVisible,buttons:s.controls.buttons,clock:s.controls.time,video:s.videoBounds,paused:s.paused}))');
        if((await info()).shown) { key(4); await delay(200); }
        key(19); await delay(300);
        const state = await info();
        assert.ok(state.shown && state.paused);
        assert.deepEqual(state.buttons.map(b=>b.label),['播放','上一集','下一集','字幕','音轨','选集','弹幕','更多']);
        assert.equal(new Set(state.buttons.map(b=>b.top)).size,1);
        assert.ok(state.buttons.every(b=>b.left>=state.video.right*.049 && b.right<=state.video.right*.951 && b.bottom<=state.video.bottom*.951));
        await delay(6200); // Let the start-of-playback notices expire before capturing the controls.
        fs.writeFileSync(path.join(directory,'player.png'), execFileSync(adb,['-s',serial,'exec-out','screencap','-p'],{maxBuffer:24e6}));
        const focused = async () => {
            const xml=run('exec-out','uiautomator','dump','/dev/tty');
            return /<node\b[^>]*text="([^"]*)"[^>]*focused="true"/.exec(xml)?.[1] || '';
        };
        const labels = [await focused()];
        for(let i=0;i<7 && labels.at(-1)!=='更多';i++) { key(22); await delay(120); labels.push(await focused()); }
        console.log('row focus:',labels);
        assert.deepEqual(labels.filter(v=>v!=='上一集'),['播放','字幕','音轨','选集','弹幕','更多']);
        assert.ok(Math.abs(await ev('api.player.getPosition()')-605000)<250,'visible arrows must not seek');
        for(const label of ['弹幕','选集','音轨','字幕']) {
            key(21); await delay(150); assert.equal(await focused(),label); key(23); await delay(250);
            const xml = run('exec-out','uiautomator','dump','/dev/tty');
            assert.ok(xml.includes('text="'+label+'"') && /alertTitle|select_dialog_listview/.test(xml),label+' dialog');
            key(4); await delay(200);
        }
        key(4); await delay(200); assert.equal((await info()).shown,false);
        key(22); key(22); await delay(1100); assert.ok(Math.abs(await ev('api.player.getPosition()')-625000)<250);
        key(21); key(21); await delay(1100); assert.ok(Math.abs(await ev('api.player.getPosition()')-605000)<250);
        await ev(`api.player.seekTo(${bookmark})`); await delay(600);
        key(4); await delay(600);
        assert.equal(await ev('api.system.debugInformation().then(s=>s.videoVisible)'),false);
        const restored = await ev(`TigerestTvNav.current()?.dataset?.episodeId===${target}.dataset.episodeId`);
        console.log('returned to episode:',restored);
        assert.ok(restored,'return to the last episode');
        fs.writeFileSync(path.join(directory,'control-row.json'),JSON.stringify({hdmiMuted:true,...state,labels,restored},null,2));
    } finally {
        try { if(started && c && await c.evaluate('api.system.debugInformation().then(s=>s.active)')){
            try {await c.evaluate('api.player.pause()');await c.evaluate(`api.player.seekTo(${bookmark})`);await delay(600);}
            finally {await c.evaluate('api.player.stop()');}
        } }
        finally { c?.close(); run('forward','--remove','tcp:'+port); }
    }
}
main(process.argv[2]).catch(e=>{console.error(e.message);process.exitCode=1;});
