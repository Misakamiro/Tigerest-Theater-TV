(function(){
    'use strict';
    let owner, serial=0, token='', pending=new Set(), route=0, lastToken='', nativeActive=false, previewAbort, gridReturn=false, lastLibrary, gridLibrary='';
    const send=(...args)=>window.tigerestAndroidApi.system.tvCatalog(...args);
    function stateHome(){return /^#!\/home(?:[/?]|$)/i.test(location.hash);}
    function returning(homeButton){
        if(!nativeActive||!lastToken)return;
        document.documentElement.classList.add('tgs-native-home');
        send('returning',lastToken,homeButton).catch(()=>{});
    }
    window.addEventListener?.('hashchange',()=>{if(stateHome()&&!gridLibrary)returning(gridReturn);});
    document.addEventListener?.('click',e=>{
        if(!e.target.closest?.('.headerHomeButton,.skinHeader a[href*="#!/home"],.skinHeader [data-action="home"]'))return;
        e.preventDefault();e.stopImmediatePropagation();window.TigerestTvCatalog.goGrid();
    },true);
    function row(g,x,resume){
        const text=document.createElement('textarea');text.innerHTML=String(x.Overview||'').replace(/<[^>]*>/g,' ');
        return {id:String(x.Id),name:String(x.Name||''),year:String(x.ProductionYear||''),overview:text.value.slice(0,1200),
            genre:(x.Genres||[]).slice(0,3).join(' · '),episode:resume?.IndexNumber?'S'+(resume.ParentIndexNumber||1)+' · E'+resume.IndexNumber:'',
            progress:Math.min(100,Math.max(0,Math.round(resume?.UserData?.PlayedPercentage||0))),
            poster:g.data.artwork(x,'poster',210)||'',hero:resume!==undefined?g.data.artwork(x,'hero',920)||'':''};
    }
    window.TigerestTvCatalog={
        homeController(host,options){
            let active,epoch=0;
            const g={options,cache:new Map(),valid(){const api=options.apiProvider();return !!active&&!active.signal.aborted&&api===g.api&&api?.getCurrentUserId()===g.user;},
                async start(){g.stop();const seq=++epoch;active=new AbortController();const signal=active.signal;
                    g.api=options.apiProvider();g.user=g.api?.getCurrentUserId();if(!g.user)return;
                    g.data=new window.TigerestHomeData(g.api);g.order=window.TigerestHomeData.normalizeOrder(window.jmpInfo?.settings?.home?.displayOrder);
                    host.replaceChildren();document.documentElement.classList.add('tgs-native-home');
                    try{g.libraries=await g.data.libraries(signal);if(seq!==epoch||!g.valid())return;
                        const key=JSON.stringify([g.api.serverId(),g.user]);g.identity=key;
                        g.selectedLibrary=g.libraries.find(l=>l.Id===gridLibrary)||g.libraries.find(l=>key===lastLibrary?.scope&&l.Id===lastLibrary.id)||g.libraries[0];
                        if(!g.selectedLibrary)throw Error();g.cards=await g.data.load(g.selectedLibrary,signal,g.order);if(seq!==epoch||!g.valid())return;
                        g.cache.set(g.selectedLibrary.Id,{at:Date.now(),cards:g.cards});if(!await window.TigerestTvCatalog.ready(g))throw Error();
                    }catch(_){if(seq!==epoch||!g.valid())return;const retry=document.createElement('button');retry.textContent='媒体库加载失败，重试';retry.onclick=()=>g.start();host.append(retry);retry.focus();}
                },scrollToBeginning(){},stop(){++epoch;active?.abort();active=null;g.cache.clear();window.TigerestTvCatalog.stop(g);},destroy(){g.stop();host.replaceChildren();}};
            return g;
        },
        goGrid(library=''){if(gridReturn)return;gridReturn=true;gridLibrary=library;if(stateHome()){returning(true);gridReturn=false;}else location.hash='!/home';},
        detailMounted(id){if(lastToken)send('detailReady',lastToken,String(id)).catch(()=>{});},
        async ready(g){
            if(!g.valid()||!g.libraries.length||!window.tigerestAndroidApi?.system?.tvCatalog)return;
            previewAbort?.abort();route++;owner=g;const t=lastToken=token=String(++serial);pending=new Set();
            const selected=g.libraries.findIndex(l=>l.Id===g.selectedLibrary?.Id);
            const libs=g.libraries.map((l,i)=>{
                const items=i===selected?g.cards.slice(0,40).map(c=>row(g,c.item,c.resumeItem||null)):[];
                const art=l.kind==='favorites'?'favorites':/动漫|动画|[阿啊]你妹|anime/i.test(l.Name)?'anime':l.CollectionType==='movies'?'movies':'series';
                return {id:String(l.Id),name:l.Name,art:'asset:'+art,railTitle:g.order==='resume'?'继续观看':'媒体精选',
                    items,home:items.map((_,i)=>i),grid:[]};
            });
            const grid=gridReturn,gridIndex=libs.findIndex(l=>l.id===gridLibrary);gridReturn=false;gridLibrary='';
            const ok=await send('ready',t,{libs,selected,grid,gridIndex,scope:JSON.stringify([g.api.serverId(),g.api.getCurrentUserId(),libs.map(l=>l.id)])});
            nativeActive=!!ok;document.documentElement?.classList.toggle('tgs-native-home',nativeActive);return ok;
        },
        cancel(t){if(t!==lastToken)return;route++;if(!stateHome()&&/^#!\/item/.test(location.hash))history.back();},
        async preview(t,index,generation){
            const g=owner,l=g?.libraries[index];if(!g?.valid()||t!==token||!l)return;
            previewAbort?.abort();const controller=previewAbort=new AbortController();
            const live=()=>g===owner&&g.valid()&&t===token&&!controller.signal.aborted;
            try{const cached=g.cache?.get(l.Id);
                const cards=cached&&Date.now()-cached.at<60000?cached.cards:await g.data.load(l,controller.signal,g.order);
                if(!live())return;g.cache?.set(l.Id,{at:Date.now(),cards});lastLibrary={scope:g.identity,id:l.Id};
                await send('preview',t,index,generation,cards.slice(0,40).map(c=>row(g,c.item,c.resumeItem||null)));
            }catch(e){if(live())await send('previewError',t,index,generation);}
        },
        stop(g){if(owner===g){const t=token;owner=null;token='';send('hide',t).catch(()=>{});}},
        async page(t,index,offset){
            const g=owner,l=g?.libraries[index],key=index+':'+offset,requests=pending;
            if(!g?.valid()||t!==token||!l||requests.has(key))return;
            requests.add(key);
            try{
                const r=await g.api.getItems(g.api.getCurrentUserId(),{...(l.kind==='favorites'?{Filters:'IsFavorite'}:{ParentId:l.Id}),
                    Recursive:true,IncludeItemTypes:'Series,Movie,Video',SortBy:'SortName',SortOrder:'Ascending',Limit:50,StartIndex:offset,Fields:'ProductionYear',EnableImages:true});
                if(g!==owner||!g.valid()||t!==token)return;
                const rows=r.Items.map(x=>row(g,x));await send('page',t,index,offset,r.TotalRecordCount??offset+rows.length,rows);
            }catch(_){if(g===owner&&t===token)await send('error',t);}
            finally{requests.delete(key);}
        },
        async open(t,id,grid,library){
            const g=owner;
            if(!g?.valid()||t!==token)return;
            const ticket=++route;
            try{
                const card=!grid&&(g.cache?.get(g.libraries[library]?.Id)?.cards||g.cards).find(c=>String(c.item.Id)===id);
                if(card&&g.order==='resume'&&card.resumeItem?.Id&&window.tigerestTvPlayEpisode){
                    const episode=await g.api.getItem(g.api.getCurrentUserId(),card.resumeItem.Id);
                    if(g!==owner||!g.valid()||t!==token||ticket!==route)return;
                    const ticks=Number(episode.UserData?.PlaybackPositionTicks);
                    if(episode.Id===card.resumeItem.Id&&Number.isSafeInteger(ticks)&&ticks>0){await window.tigerestTvPlayEpisode(episode.Id,g.api.serverId(),ticks);return;}
                }
                const item=card?.item||{Id:id,Type:'Video'};
                if(g!==owner||!g.valid()||t!==token||ticket!==route)return;
                await g.options.router.showItem({...item,ServerId:g.api.serverId()},g.api.serverId());
            }catch(_){if(ticket===route)await send('failedOpen',t);}
        }
    };
})();
