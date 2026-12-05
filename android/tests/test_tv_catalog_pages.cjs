const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function catalog(getItems) {
    const calls = [];
    const window = {tigerestAndroidApi:{system:{tvCatalog:async (...args) => { calls.push(args); return true; }}}};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../app/src/main/assets/tvCatalog.js'),'utf8'), {
        window, AbortController, document:{createElement:()=>({value:''})}
    });
    const library = {Id:'favorites',Name:'Favorites',kind:'favorites'};
    const gallery = {valid:()=>true,libraries:[library],selectedLibrary:library,cards:[],
        api:{getItems,getCurrentUserId:()=>'u',serverId:()=>'s'},data:{artwork:()=>''}};
    return {api:window.TigerestTvCatalog,calls,gallery};
}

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
