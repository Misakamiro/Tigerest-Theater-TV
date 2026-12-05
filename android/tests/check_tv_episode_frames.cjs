// Start on the real series detail page. Only allow playback on a muted HDMI sink.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {adb, serial, run, connect, delay} = require('./cdp.cjs');

async function main(route, episode, directory) {
    assert.ok(['resume', 'episode'].includes(route) && Number.isInteger(episode) && episode > 0);
    fs.mkdirSync(directory, {recursive:true});
    const pkg = 'top.tigerest.theater.tvnext.debug';
    const port = run('forward','tcp:0','localabstract:webview_devtools_remote_' + run('shell','pidof',pkg));
    let client, started = false;
    try {
        client = await connect(pkg, Number(port));
        const evaluate = client.evaluate;
        const detail = await evaluate(`(() => {
            const cards = Array.from(document.querySelectorAll('.tgs-episode')).filter(n=>n.offsetWidth);
            const resume = Array.from(document.querySelectorAll('.btnResume')).find(n=>n.offsetWidth);
            return {id:cards[${episode - 1}]?.dataset.episodeId, resume:!!resume};
        })()`);
        assert.ok(detail?.id && (route !== 'resume' || detail.resume), 'open the populated detail page first');
        const music = run('shell','dumpsys','audio').match(/^- STREAM_MUSIC:[\s\S]*?(?=^- STREAM_|\n\s*\n)/m)?.[0] || '';
        assert.match(music, /^\s*Muted: true\s*$/m);
        assert.match(music, /^\s*Devices: hdmi\s*$/m);
        assert.match(music, /^\s*streamVolume:\s*0\s*$/m);
        assert.match(music, /\(hdmi\): 0(?:,|\s|$)/);
        started = true;
        await evaluate(route === 'resume'
            ? `Array.from(document.querySelectorAll('.btnResume')).find(n=>n.offsetWidth).click()`
            : `Array.from(document.querySelectorAll('.tgs-episode')).filter(n=>n.offsetWidth)[${episode - 1}].click()`);
        const state = () => evaluate(`Promise.all([api.system.debugInformation(),api.player.mpvDiagnostics(),api.player.getPosition(),api.player.getCurrentWebPlaylistItemId(),api.player.getWebPlaylist()]).then(([s,d,time,key,q])=>({id:q.find(n=>n.PlaylistItemId===key)?.Id,active:s.active,visible:s.videoVisible,controls:s.controlsVisible,paused:s.paused,time,video:[d.sourceWidth,d.sourceHeight],hw:d.hwdec,audio:d.audioTrack,vo:d.currentVo,decoderDrops:d.decoderDrops,outputDrops:d.outputDrops}))`);
        let s;
        for (let i=0;i<45;i++) {
            s = await state();
            if (s.active && s.visible && !s.controls && s.video[0] && s.time > 0) break;
            await delay(400);
        }
        assert.ok(s?.visible && !s.controls && s.video[0], 'video must be visible with controls hidden');
        assert.equal(String(s.id),String(detail.id),'both routes must open the requested episode');
        const layers = run('shell','dumpsys','SurfaceFlinger','--list').split('\n').filter(v=>v.includes(pkg) && v.includes('SurfaceView'));
        const samples = [];
        for (let i=0;i<3;i++) {
            const shot = execFileSync(adb,['-s',serial,'exec-out','screencap','-p'],{maxBuffer:24*1024*1024,timeout:15000});
            fs.writeFileSync(path.join(directory,`${route}-${i}.png`),shot);
            s = await state();
            const {id,...publicState} = s;
            samples.push({...publicState, matchesEpisodeId:id != null && String(id)===String(detail.id)});
            await delay(650);
        }
        const report = {route,episode,muted:true,videoLayers:layers.length,samples};
        fs.writeFileSync(path.join(directory,route+'.json'), JSON.stringify(report,null,2));
        console.log(JSON.stringify(report));
        assert.ok(samples.every(s=>s.visible && !s.controls && s.video[0] > 0));
        assert.ok(samples.every(s=>s.matchesEpisodeId), 'the selected episode changed during sampling');
        assert.ok(samples[2].time > samples[0].time);
    } finally {
        try { if (client && started) await client.evaluate('api.player.stop()'); }
        finally { client?.close(); run('forward','--remove','tcp:'+port); }
    }
}
main(process.argv[2],Number(process.argv[3]),process.argv[4]).catch(error=>{console.error(error.message.split('\n')[0].replace(/https?:\/\/\S+/g,'[redacted]'));process.exitCode=1;});
