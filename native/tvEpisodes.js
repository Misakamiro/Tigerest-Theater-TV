(function () {
    'use strict';
    function group(api, records) {
        const seasons = new Map();
        for (const e of records) {
            if (!e.Id || e.LocationType === 'Virtual') continue;
            const key = e.SeasonId || String(e.ParentIndexNumber ?? '');
            if (!seasons.has(key)) seasons.set(key,{name:e.SeasonName || (e.ParentIndexNumber === 0 ? '特别篇' : `第 ${e.ParentIndexNumber ?? 1} 季`),items:[]});
            const tags = e.ImageTags || {}, type = tags.Primary ? 'Primary' : tags.Thumb ? 'Thumb' : '';
            seasons.get(key).items.push({id:e.Id,number:e.IndexNumber ?? '',name:e.Name || '',overview:e.Overview || '暂无本集介绍',
                minutes:Math.round((e.RunTimeTicks || 0)/600000000), image:type ? api.getImageUrl(e.Id,{type,tag:tags[type],maxWidth:480,quality:85}) : ''});
        }
        return Array.from(seasons.values());
    }
    if (typeof module !== 'undefined' && module.exports && typeof window === 'undefined') { module.exports = {group}; return; }
    const node = (tag, cls, text) => { const e=document.createElement(tag); if(cls)e.className=cls; if(text)e.textContent=text; return e; };
    let panel, images;
    const reset=()=>{images?.disconnect();panel?.remove();panel=null;};
    function render(host, seasons, play, live, seriesName) {
        panel=node('section','tgs-episode-seasons');
        images=new IntersectionObserver(entries=>{ for(const entry of entries) if(entry.isIntersecting) {
            const image=entry.target; image.src=image.dataset.src; images.unobserve(image);
        } },{rootMargin:'120px 220px'});
        for(const season of seasons) {
            const row=node('section','tgs-episode-season'), title=node('h2','',season.name), count=node('small','',`${season.items.length} 集`);
            if(seriesName) row.append(node('div','tgs-episode-series',seriesName));
            title.append(count); row.append(title);
            const rail=node('div','tgs-episode-rail'), info=node('div','tgs-episode-info'), label=node('strong','','本集介绍'), full=node('p');
            info.append(label,full); row.append(rail,info); panel.append(row);
            for(const item of season.items) {
                const button=node('button','tgs-episode'), still=node('span','tgs-episode-still'); button.type='button'; button.dataset.episodeId=item.id;
                if(item.image) { const img=node('img'); img.alt=''; img.dataset.src=item.image; still.append(img); images.observe(img); }
                else still.textContent='暂无剧照';
                const meta=node('span','tgs-episode-meta',`第 ${item.number} 集`); if(item.minutes)meta.append(node('span','',`${item.minutes} 分钟`));
                button.append(still,meta,node('strong','',item.name),node('span','tgs-episode-summary',item.overview)); rail.append(button);
                const select=()=>{ full.textContent=item.overview; label.textContent=`第 ${item.number} 集 · 本集介绍`; };
                if(rail.firstChild===button) select();
                button.addEventListener('focus',select);
                button.addEventListener('tgs-episode-selected',select);
                button.onclick=()=>{ if(!live())return; select(); Promise.resolve().then(()=>play(item.id)).catch(()=>{full.textContent='播放失败，请重试。';}); };
            }
        }
        host.replaceChildren(panel);
    }
    window.TigerestTvEpisodes={mount(host,api,records,play,live,name){reset();render(host,group(api,records),play,live,name);},
        unmount(view){if(panel&&view.contains(panel))reset();}};
}());
