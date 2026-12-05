const assert = require('node:assert/strict');
const {connect, run} = require('./cdp.cjs');
(async () => {
    const pkg = 'top.tigerest.theater.tvnext.debug';
    const port = Number(run('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + run('shell', 'pidof', pkg)));
    let client;
    try {
        client = await connect(pkg, port);
        const result = await client.evaluate(`(() => {
            const stage = document.querySelector('.tg-home-stage');
            const layer = document.querySelector('.tg-hero-images');
            const poster = document.querySelector('.tg-cover img');
            if (!stage || !layer || !poster || stage.clientHeight < 10) throw Error('Open the populated TV home first');
            const hero = layer.querySelector('img');
            const imageBudget = img => {
                const params = new URL(img.currentSrc || img.src).searchParams;
                return {request: Number(params.get('maxWidth')), display: Math.ceil(img.getBoundingClientRect().width * devicePixelRatio)};
            };
            return {stage: stage.clientHeight, layer: layer.offsetHeight, posterTop: poster.offsetTop,
                posterHeight: poster.offsetHeight, cardHeight: poster.parentElement.clientHeight,
                posterBudget: imageBudget(poster), heroBudget: imageBudget(hero)};
        })()`);
        console.log(result);
        assert.ok(result.layer >= result.stage - 2, 'backdrop fills stage');
        assert.ok(Math.abs(result.posterTop) <= 1 && Math.abs(result.posterHeight - result.cardHeight) <= 2, 'poster fills card from the top');
        for (const budget of [result.posterBudget,result.heroBudget]) {
            assert.ok(budget.request >= budget.display && budget.request <= budget.display * 1.25, 'request full slot resolution without oversized artwork');
        }
    } finally { client?.close(); run('forward', '--remove', 'tcp:' + port); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
