const assert = require('node:assert/strict');
const path = require('node:path');
const withBrowser = require('./community_browser.cjs');

withBrowser({
    '/': {type:'text/html',body:'<main></main><script src="/gallery.js"></script>'},
    '/gallery.js': {path:path.join(__dirname,'../native/homeGallery.js')}
}, async ({evaluate}) => {
    const result = await evaluate(`(async()=>{
        window.jmpInfo={tv:true};window.tigerestTvPerformance=()=>true;
        const api={serverAddress:()=>'local',serverId:()=>'s',getCurrentUserId:()=>'u'};
        window.TigerestHomeData=class {
            static normalizeOrder(){return 'resume';} static orders={resume:'继续观看'};
            async libraries(){return [{Id:'l',Name:'库'}];}
            async load(){return [{item:{Id:'a',Name:'作品'}}];}
            artwork(){return '/cover.jpg';} async loadWatchProgress(){}
        };
        window.TigerestTvCatalog={stop(){},ready:async()=>true};
        const g=new TigerestHomeGallery(document.querySelector('main'),{apiProvider:()=>api});
        await g.start();
        const hidden=[g.cards.length,g.coverList.children.length,!!g.timer];
        window.TigerestTvCatalog.ready=async()=>false;
        await g.start();
        const visible=[g.coverList.children.length,g.title.textContent];
        g.destroy();
        return {hidden,visible};
    })()`);
    assert.deepEqual(result.hidden,[1,0,false],'native home must not render a second gallery');
    assert.deepEqual(result.visible,[0,''],'a failed native handoff must not render the old web home');
},{args:process.platform==='win32'?['--do-not-de-elevate']:[]}).catch(e=>{console.error(e);process.exitCode=1;});
