const assert = require('node:assert/strict');
const path = require('node:path');
const withBrowser = require('./community_browser.cjs');

withBrowser({
    '/': {type:'text/html', body:'<header class="skinHeader">Emby</header><main></main><aside></aside><script src="/gallery.js"></script>'},
    '/gallery.js': {path:path.join(__dirname,'../native/homeGallery.js')}
}, async ({evaluate}) => {
    const result = await evaluate(`(async () => {
        const opts = {apiProvider: () => null};
        const first = new TigerestHomeGallery(document.querySelector('main'), opts);
        await first.start();
        const second = new TigerestHomeGallery(document.querySelector('aside'), opts);
        await second.start();
        first.destroy();
        const headerVisible = () => !!document.querySelector('header').offsetWidth;
        const oldDestroyed = headerVisible();
        second.stop();
        return [oldDestroyed, headerVisible()];
    })()`);
    assert.deepEqual(result, [false, true], 'only the current gallery releases the original header');
}).catch(error => { console.error(error); process.exitCode = 1; });
