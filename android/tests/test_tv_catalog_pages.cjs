const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function catalog(getItems, hash='#!/home', document={createElement:()=>({value:''})}) {
    const calls = [];
    const window = {tigerestAndroidApi:{system:{tvCatalog:async (...args) => { calls.push(args); return true; }}}};
    const location={hash,replace(value){this.hash=value;}};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../app/src/main/assets/tvCatalog.js'),'utf8'), {
        window, location, AbortController, document
    });
    const library = {Id:'favorites',Name:'Favorites',kind:'favorites'};
    const gallery = {valid:()=>true,libraries:[library],selectedLibrary:library,cards:[],
        api:{getItems,getCurrentUserId:()=>'u',serverId:()=>'s'},data:{artwork:()=>''}};
    return {api:window.TigerestTvCatalog,calls,gallery,location};
}

test('first automatic web library resume opens native home, not a grid',async()=>{
    const {api,gallery,calls,location}=catalog(undefined,'#!/tv');
    api.resumeWebLibrary('favorites');
    assert.equal(location.hash,'#!/home');
    await api.ready(gallery);
    assert.equal(calls.at(-1)[2].grid,false);
});

test('router goHome from startup after authentication is not a top-bar grid command',async()=>{
    const {api,gallery,calls,location}=catalog(undefined,'#!/startup/login.html');
    api.goGrid();
    assert.match(location.hash,/!\/home$/);
    await api.ready(gallery);
    assert.equal(calls.at(-1)[2].grid,false);
});

test('confirmed library command from detail enters that grid',async()=>{
    const {api,gallery,calls,location}=catalog(undefined,'#!/item');
    await api.ready(gallery);
    api.goGrid('favorites');
    assert.match(location.hash,/!\/home$/);
    await api.ready(gallery);
    assert.equal(calls.at(-1)[2].grid,true);
    assert.equal(calls.at(-1)[2].gridIndex,0);
});

test('signing in again discards the previous grid intent; restored session is untouched',async()=>{
    const {api,gallery,calls}=catalog(undefined,'#!/item');
    let redirects=0;
    const home=()=>++redirects;
    assert.equal(api.sessionRoute(true,false,'/item',home),false);
    await api.ready(gallery);
    api.goGrid('favorites');
    assert.equal(api.sessionRoute(false,true,'/startup/login.html',home),false);
    assert.equal(calls.at(-1)[0],'signedOut');
    assert.equal(api.sessionRoute(true,false,'/tv',home).redirect,1);
    assert.equal(api.sessionRoute(true,false,'/home',home),false);
    await api.ready(gallery);
    assert.equal(calls.at(-1)[2].grid,false);
    assert.equal(redirects,1);
});

test('detail menu uses the full library drawer and closes without requesting a native grid',async()=>{
    const classes=new Set(['tgs-catalog-detail']);
    const panels=new Set();
    const doc={documentElement:{classList:{contains:c=>classes.has(c),add:c=>classes.add(c),remove:c=>classes.delete(c),toggle(){}}},
        querySelector:s=>s==='.mainDrawer'?{}:null,body:{append:n=>panels.add(n)},createElement:()=>({remove(){panels.delete(this);}})};
    const {api,gallery,calls,location}=catalog(undefined,'#!/item',doc);
    await api.ready(gallery);
    assert.equal(api.openDetailDrawer(),true);
    assert.equal(api.openDetailDrawer(),true);
    assert.equal(panels.size,1);
    assert.ok(classes.has('tgs-detail-menu'));
    assert.equal(api.closeDetailDrawer(),true);
    assert.equal(panels.size,0);
    assert.ok(!classes.has('tgs-detail-menu'));
    assert.equal(location.hash,'#!/item');
    assert.equal(calls.length,1);
});

test('empty favorites returns an empty page without requesting another library', async () => {
    const queries = [];
    const {api,calls,gallery} = catalog(async (_,q) => { queries.push(q); return {Items:[],TotalRecordCount:0}; });
    await api.ready(gallery);
    const token = calls[0][1];
    await api.page(token,0,0);
    assert.equal(queries.length,1);
    assert.equal(queries[0].Filters,'IsFavorite');
    assert.equal(queries[0].ParentId,undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(calls[1])),['page',token,0,0,0,[]]);
});

test('a slower library preview cannot replace a newer empty library', async () => {
    const {api,calls,gallery}=catalog();
    gallery.libraries.push({Id:'movies',Name:'Movies'},{Id:'empty',Name:'Empty'});
    const replies=new Map();
    gallery.data.load=l=>new Promise(resolve=>replies.set(l.Id,resolve));
    await api.ready(gallery);
    const t=calls[0][1];
    assert.equal(typeof api.preview,'function');
    const first=api.preview(t,1,4),second=api.preview(t,2,5);
    replies.get('empty')([]);await second;
    replies.get('movies')([{item:{Id:'late'}}]);await first;
    assert.deepEqual(JSON.parse(JSON.stringify(calls.filter(c=>c[0]==='preview'))),[['preview',t,2,5,[]]]);
});

test('late favorites response cannot update or unlock the next gallery request', async () => {
    const replies = [];
    const {api,calls,gallery} = catalog(()=>new Promise(resolve=>replies.push(resolve)));
    await api.ready(gallery);
    const old = calls.at(-1)[1], stale = api.page(old,0,0);
    await api.ready({...gallery});
    const token = calls.at(-1)[1], fresh = api.page(token,0,0);
    replies[0]({Items:[{Id:'old'}],TotalRecordCount:1});
    await stale;
    await api.page(token,0,0);
    assert.equal(replies.length,2);
    assert.equal(calls.filter(c=>c[0]==='page').length,0);
    replies[1]({Items:[{Id:'current'}],TotalRecordCount:1});
    await fresh;
    const pages = calls.filter(c=>c[0]==='page');
    assert.equal(pages.length,1);
    assert.equal(pages[0][1],token);
    assert.equal(pages[0][5][0].id,'current');
});
