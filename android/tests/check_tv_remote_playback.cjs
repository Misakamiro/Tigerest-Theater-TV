// Run on the TV debug client's chooser with a local seekable clip at least 70 s long.
const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http');
const {connect,run,delay}=require('./cdp.cjs');
async function main(file) {
 const size=fs.statSync(file).size;
 const server=http.createServer((req,res)=>{
  if(req.url!=='/clip.mp4'){res.writeHead(404).end();return;}
  const m=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||''),start=m?+m[1]:0,end=m&&m[2]?Math.min(+m[2],size-1):size-1;
  if(start>end){res.writeHead(416).end();return;}
  res.writeHead(m?206:200,{'Accept-Ranges':'bytes','Content-Type':'video/mp4','Content-Length':end-start+1,...(m?{'Content-Range':`bytes ${start}-${end}/${size}`}:{})});
  const stream=fs.createReadStream(file,{start,end});res.on('close',()=>stream.destroy());stream.pipe(res);
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
 let c,started=false,forward;
 try {
  run('reverse','tcp:'+port,'tcp:'+port);
  forward=Number(run('forward','tcp:0','localabstract:webview_devtools_remote_'+run('shell','pidof','top.tigerest.theater.tvnext.debug')));
  c=await connect('top.tigerest.theater.tvnext.debug',forward);
  assert.equal(new URL(c.page.url).origin,'https://appassets.androidplatform.net','run only on the server chooser');
  const info=()=>c.evaluate('api.system.debugInformation().then(s=>({controls:s.controlsVisible,visible:s.videoVisible,paused:s.paused}))');
  const position=()=>c.evaluate('api.player.getPosition()');const key=code=>run('shell','input','keyevent',String(code));
  const music=run('shell','dumpsys','audio').match(/^- STREAM_MUSIC:[\s\S]*?(?=^- STREAM_|\n\s*\n)/m)?.[0]||'';
  for(const re of [/^\s*Muted: true\s*$/m,/^\s*Devices: hdmi\s*$/m,/^\s*streamVolume:\s*0\s*$/m,/\(hdmi\): 0(?:,|\s|$)/]) assert.match(music,re);
  started=true;
  await c.evaluate(`api.player.load('http://127.0.0.1:${port}/clip.mp4',{autoplay:true,startMilliseconds:15000},{type:'video',metadata:{Id:'tv-fixture',Name:'播放测试'},headers:{}},1,-1)`);
  for(let i=0;i<45 && await position()<15500;i++)await delay(300);
  const diagnostic=await c.evaluate('api.player.mpvDiagnostics().then(s=>({hwdec:s.hwdec,width:s.sourceWidth,height:s.sourceHeight,decoderDrops:s.decoderDrops,outputDrops:s.outputDrops}))');
  console.log('decoder:',diagnostic); assert.ok(diagnostic.width>0 && diagnostic.hwdec && diagnostic.hwdec!=='no');
  assert.ok((await info()).visible);for(let i=0;i<35 && (await info()).controls;i++)await delay(300);
  assert.equal((await info()).controls,false,'initial controls auto-hide');assert.ok((await info()).visible,'still playing');
  key(23);await delay(600);console.log('after OK',await info());assert.ok((await info()).paused,'hidden OK pauses');assert.equal((await info()).controls,false,'hidden OK did not reveal controls');
  const p0=await position();for(let i=0;i<3;i++)key(22);await delay(1250);const p1=await position();
  for(let i=0;i<3;i++)key(21);await delay(1250);const p2=await position();
  console.log('seek ms:',{p0,p1,p2,forward:p1-p0,backward:p2-p1});
  assert.ok(Math.abs(p1-p0-30000)<1600 && Math.abs(p2-p1+30000)<1600,'quick seek accumulation');
  key(19);await delay(300);assert.ok((await info()).controls);key(22);await delay(300);assert.ok(Math.abs(await position()-p2)<1000);
  key(4);await delay(250);assert.equal((await info()).controls,false);key(23);await delay(350);assert.equal((await info()).paused,false);
  console.log('TV remote playback checks passed');
 } finally {
  try { if(started && c)await c.evaluate('api.player.stop()'); } finally {c?.close();if(forward)run('forward','--remove','tcp:'+forward);run('reverse','--remove','tcp:'+port);server.closeAllConnections();server.close();}
 }
}
main(process.argv[2]).catch(e=>{console.error(e.message);process.exitCode=1;});
