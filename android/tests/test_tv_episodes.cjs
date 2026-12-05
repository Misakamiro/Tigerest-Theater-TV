const test = require('node:test');
const assert = require('node:assert/strict');
const episodes = require('../../native/tvEpisodes.js');

test('same episode number in two seasons retains distinct item and artwork identities', () => {
    const api = {getImageUrl:(id, options)=>`${id}/${options.type}/${options.tag}`};
    const seasons = episodes.group(api,[{Id:'e1',SeasonId:'s1',ParentIndexNumber:1,IndexNumber:1,Name:'One',ImageTags:{Primary:'a'},Overview:'First'},
        {Id:'e2',SeasonId:'s2',ParentIndexNumber:2,IndexNumber:1,Name:'Two',ImageTags:{Thumb:'b'},Overview:'Second',RunTimeTicks:14400000000}]);
    assert.equal(seasons.length,2);
    assert.deepEqual(seasons.map(s=>s.items[0].image),['e1/Primary/a','e2/Thumb/b']);
    assert.deepEqual(seasons.map(s=>s.items[0].overview),['First','Second']);
    assert.equal(seasons[1].items[0].minutes,24);
});

test('missing still is not replaced with a different episode or season poster',()=>{
    const [s] = episodes.group({getImageUrl:()=>assert.fail('unexpected image request')},[{Id:'x',ParentIndexNumber:0,IndexNumber:0,ParentBackdropItemId:'other'}]);
    assert.equal(s.items[0].image,''); assert.equal(s.items[0].number,0);
});
