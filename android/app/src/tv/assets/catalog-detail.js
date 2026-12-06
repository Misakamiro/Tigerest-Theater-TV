define(['modules/viewmanager/baseview.js','connectionManager','appRouter','modules/itemcontextmenu.js'],function(base,connections,router,menu){
    'use strict';
    const Base=base.default||base, manager=connections.default||connections, routes=router.default||router, commands=menu.default||menu;
    function Detail(view,params){Base.apply(this,arguments);this.itemId=params.id;this.epoch=0;}
    Detail.prototype=Object.create(Base.prototype);
    Detail.prototype.constructor=Detail;
    Detail.prototype.onResume=function(){
        Base.prototype.onResume.apply(this,arguments);
        document.documentElement.classList.add('tgs-catalog-detail');
        const view=this.view,id=this.itemId,api=manager.currentApiClient(),uid=api.getCurrentUserId(),seq=++this.epoch;
        const live=()=>seq===this.epoch&&api===manager.currentApiClient()&&uid===api.getCurrentUserId();
        const q=s=>view.querySelector(s),status=q('[role=status]'),actions=q('.mainDetailButtons');
        const ready=()=>{if(live())window.TigerestTvCatalog.detailMounted(id);};
        const play=async target=>{
            const media=await api.getItem(uid,target);if(!live())return;
            return window.tigerestTvPlayEpisode(media.Id,api.serverId(),Number(media.UserData?.PlaybackPositionTicks)||0);
        };
        const button=(label,act,cls)=>{const b=document.createElement('button');b.type='button';b.className=cls||'';b.textContent=label;
            b.onclick=async()=>{if(b.dataset.busy)return;b.dataset.busy='1';try{await act(b);}catch(_){if(live())status.textContent='操作失败，请重试。';}finally{delete b.dataset.busy;}};
            actions.append(b);return b;};
        const render=async()=>{
            const item=await api.getItem(uid,id);if(!live())return;
            routes.setTitle?.(item.Name);q('h1').textContent=item.Name;
            q('.tgs-detail-meta').textContent=[item.ProductionYear,...(item.Genres||[]).slice(0,3)].filter(Boolean).join('  ·  ');
            q('.tgs-detail-overview').textContent=(item.Overview||'').replace(/<[^>]*>/g,' ');
            const art=new window.TigerestHomeData(api).artwork(item,'poster',330);if(art)q('img').src=art;
            const series=['Season','Series'].includes(item.Type),user=item.UserData||{};let episodes;
            if(series)episodes=api.getEpisodes(item.SeriesId||item.Id,{UserId:uid,Fields:'Overview,RunTimeTicks,SeasonName',IsMissing:false,IsVirtualUnaired:false,...(item.Type==='Season'?{SeasonId:item.Id}:{})}).then(r=>(r.Items||[]).filter(e=>e.LocationType!=='Virtual'));
            status.textContent='';actions.replaceChildren();
            const primary=button(user.PlaybackPositionTicks||user.PlayedPercentage>0?'继续播放':'播放',async()=>{
                if(!series)return play(id);
                const list=await episodes;if(!live())return;const next=list.find(e=>e.UserData?.PlaybackPositionTicks>0)||list.find(e=>!e.UserData?.Played)||list[0];
                if(next)return play(next.Id);status.textContent='暂无可播放的分集。';
            },'btnPlay');
            if(window.TigerestWatch?.available?.())button('一起看',()=>window.TigerestWatch.watchItem(id));
            button(user.Played?'已看':'标为已看',async b=>{const value=!user.Played;await api[value?'markPlayed':'markUnplayed'](uid,[id]);if(live()){user.Played=value;b.textContent=value?'已看':'标为已看';}});
            button(user.IsFavorite?'已收藏':'收藏',async b=>{const value=!user.IsFavorite;await api.updateFavoriteStatus(uid,[id],value);if(live()){user.IsFavorite=value;b.textContent=value?'已收藏':'收藏';}});
            button('更多',async b=>{const user=await api.getCurrentUser();if(live())return commands.show({items:[item],user,positionTo:b,open:false,play:false,playFromBeginning:true,edit:true,editImages:true,share:true,deleteItem:true,showSeason:true,navigateOnDelete:'back',favorites:true});});
            ready();requestAnimationFrame(()=>{if(live()&&!this.savedEpisode)window.TigerestTvNav?.focusDetailAction(primary);});
            if(episodes){const all=await episodes;if(!live())return;
                window.TigerestTvEpisodes.mount(q('.tgs-season-host'),api,all,play,live,item.SeriesName||item.Name);
                if(this.savedEpisode){const e=Array.from(view.querySelectorAll('[data-episode-id]')).find(e=>e.dataset.episodeId===this.savedEpisode);e?.focus({preventScroll:true});view.scrollTop=this.savedTop||0;}
            }
        };
        render().catch(()=>{if(live()){status.textContent='详情加载失败';button('重试',()=>render());ready();}});
    };
    Detail.prototype.onPause=function(){this.savedEpisode=this.view.querySelector(':focus')?.dataset.episodeId;this.savedTop=this.view.scrollTop;++this.epoch;
        document.documentElement.classList.remove('tgs-catalog-detail');
        window.TigerestTvCatalog.detailLeaving();
        window.TigerestTvEpisodes.unmount(this.view);Base.prototype.onPause.apply(this,arguments);};
    return {default:Detail};
});
