// Compare the real episode against an independently decoded still at the same PTS.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {adb,serial,run,connect,delay} = require('./cdp.cjs');
async function main(directory, mode) {
    assert.ok(['normal','deband-off'].includes(mode));
    const pkg='top.tigerest.theater.tvnext.debug';
    const port=run('forward','tcp:0','localabstract:webview_devtools_remote_'+run('shell','pidof',pkg));
    let c,started=false,original;
    try {
        c=await connect(pkg,Number(port));
        if (!await c.evaluate(`document.querySelector('.itemName-primary')?.innerText.includes('学生会也有洞') && !!document.querySelectorAll('.tgs-episode')[7]`)) {
            await c.evaluate(`Array.from(document.querySelectorAll('.tg-cover')).find(e=>e.innerText.includes('学生会也有洞')).focus()`);
            for(let i=0;i<50 && !await c.evaluate(`document.querySelector('.tg-hero-title')?.textContent.includes('学生会也有洞')`);i++) await delay(250);
            assert.match(await c.evaluate(`document.querySelector('.tg-hero-title')?.textContent`),/学生会也有洞/);
            await c.evaluate(`document.querySelector('.tg-home-hero').click()`);
        }
        for(let i=0;i<50 && !await c.evaluate(`!!document.querySelectorAll('.tgs-episode')[7]`);i++) await delay(250);
        assert.match(await c.evaluate(`document.querySelector('.itemName-primary').innerText`),/学生会也有洞/);
        const expected=await c.evaluate(`document.querySelectorAll('.tgs-episode')[7].dataset.episodeId`);
        if(mode==='deband-off') {
            original=await c.evaluate(`api.settings.value('mpv','deband')`);
            assert.equal(typeof original,'boolean');
            await c.evaluate(`api.settings.setValue('mpv','deband',false)`);
        }
        const music=run('shell','dumpsys','audio').match(/^- STREAM_MUSIC:[\s\S]*?(?=^- STREAM_|\n\s*\n)/m)?.[0]||'';
        for(const re of [/^\s*Muted: true\s*$/m,/^\s*Devices: hdmi\s*$/m,/^\s*streamVolume:\s*0\s*$/m,/\(hdmi\): 0(?:,|\s|$)/]) assert.match(music,re);
        started=true;
        await c.evaluate(`document.querySelectorAll('.tgs-episode')[7].click()`);
        for(let i=0;i<80 && !await c.evaluate('api.player.mpvDiagnostics().then(x=>x.sourceWidth>0)');i++) await delay(200);
        await c.evaluate('api.player.pause()');
        await c.evaluate('api.player.seekTo(605000)');
        await delay(2200);
        const s=await c.evaluate(`Promise.all([api.player.getPosition(),api.player.mpvDiagnostics(),api.system.debugInformation(),api.player.getWebPlaylist(),api.player.getCurrentWebPlaylistItemId()]).then(([t,d,s,q,k])=>({t,hw:d.hwdec,vo:d.currentVo,w:d.sourceWidth,paused:s.paused,id:q.find(e=>e.PlaylistItemId===k)?.Id}))`);
        assert.equal(String(s.id),String(expected));assert.ok(s.paused && s.w===1920 && Math.abs(s.t-605000)<120);
        const file=path.join(directory,`compare-605-${mode}.png`);
        fs.writeFileSync(file,execFileSync(adb,['-s',serial,'exec-out','screencap','-p'],{maxBuffer:24e6}));
        const rgb = f => execFileSync('ffmpeg',['-v','error','-i',f,'-vf','scale=128:72,crop=96:32:16:18','-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
        const ref=rgb(path.join(directory,'source-605.jpg')),shot=rgb(file);
        assert.equal(ref.length,96*32*3);assert.equal(shot.length,ref.length);
        const mae=shot.reduce((total,v,i)=>total+Math.abs(v-ref[i]),0)/ref.length;
        console.log({mode,position:s.t,vo:s.vo,hw:s.hw,pixelMeanAbsoluteError:mae});
        assert.ok(mae<24,'the composited image does not match the known bright frame');
    } finally {
        try { if(started) await c.evaluate('api.player.stop()'); }
        finally { try { if(typeof original==='boolean') await c.evaluate(`api.settings.setValue('mpv','deband',${original})`); }
            finally { c?.close();run('forward','--remove','tcp:'+port); } }
    }
}
main(process.argv[2],process.argv[3]||'normal').catch(e=>{console.error(e.message.replace(/https?:\/\/\S+/g,'[media]').split('\n')[0]);process.exitCode=1});
