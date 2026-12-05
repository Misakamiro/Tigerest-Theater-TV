// Produce an offline, read-only visual fixture. Never serialize server URLs, IDs or credentials.
const {connect,run}=require('../tests/cdp.cjs');
const fs=require('node:fs'),path=require('node:path');
const dir=process.argv[2],pkg='top.tigerest.theater.tvnext.debug';
async function main(){
    fs.mkdirSync(dir,{recursive:true});
    const port=run('forward','tcp:0','localabstract:webview_devtools_remote_'+run('shell','pidof',pkg));
    let c;
    try{
        c=await connect(pkg,+port);const e=c.evaluate;
        const count=await e(`(()=>{const g=window.TigerestHomeMotion?.gallery;if(!g?.active||!g.cards.length)throw Error('Open the populated home');return g.libraries.length})()`);
        const catalog=[];
        for(let i=0;i<count;i++){
            const lib=await e(`(async()=>{const g=TigerestHomeMotion.gallery,l=g.libraries[${i}],api=g.api;
                const q={...(l.kind==='favorites'?{Filters:'IsFavorite'}:{ParentId:l.Id}),Recursive:true,IncludeItemTypes:'Series,Movie,Video',SortBy:'SortName',SortOrder:'Ascending',Limit:100,Fields:'Overview,Genres,ProductionYear',EnableImages:true};
                const r=await api.getItems(api.getCurrentUserId(),q);
                while(r.Items.length<r.TotalRecordCount){const next=await api.getItems(api.getCurrentUserId(),{...q,StartIndex:r.Items.length});if(!next.Items.length||next.Items[0].Id===r.Items[0].Id)throw Error('incomplete library page');r.Items.push(...next.Items);}
                const recent=l.Id===g.selectedLibrary.Id?g.cards.slice(0,24):[];
                const items=[...recent.map(x=>x.item),...r.Items];const unique=[...new Map(items.map(x=>[x.Id,x])).values()];const num=x=>unique.findIndex(a=>a.Id===x.Id);
                window.__tgPreviewItems=unique;
                return {name:l.Name,total:r.TotalRecordCount??r.Items.length,home:recent.map(c=>num(c.item)),grid:r.Items.map(num),items:unique.map(x=>{const resume=recent.find(c=>c.item.Id===x.Id)?.resumeItem;const text=document.createElement('textarea');text.innerHTML=String(x.Overview||'').replace(/<[^>]*>/g,' ');return {name:x.Name,year:String(x.ProductionYear||x.PremiereDate?.slice(0,4)||''),overview:text.value.trim(),genre:(x.Genres||[]).slice(0,3).join(' · '),episode:resume?.IndexNumber?'S'+(resume.ParentIndexNumber||1)+' · E'+resume.IndexNumber:'',progress:Math.min(100,Math.max(0,Math.round(resume?.UserData?.PlayedPercentage||0)))}})};
            })()`);
            if(!lib.home.length)lib.home=lib.grid.slice(0,12);
            const jobs=lib.items.flatMap((_,j)=>[['poster',j],...(lib.home.includes(j)?[['hero',j]]:[])]);
            let n=0,missing=0;
            async function worker(){while(n<jobs.length){const [kind,j]=jobs[n++],name=`${i}-${j}-${kind}.jpg`;
                const image=await e(`(async()=>{try{const g=TigerestHomeMotion.gallery,x=window.__tgPreviewItems[${j}],u=g.data.artwork(x,'${kind}',${kind==='hero'?920:210});if(!u)return null;
                    const resp=await fetch(u);if(!resp.ok)return null;const b=await createImageBitmap(await resp.blob());const canvas=document.createElement('canvas'),ratio=Math.min(1,${kind==='hero'?1392:320}/b.width,${kind==='hero'?940:490}/b.height);canvas.width=Math.max(1,Math.round(b.width*ratio));canvas.height=Math.max(1,Math.round(b.height*ratio));canvas.getContext('2d').drawImage(b,0,0,canvas.width,canvas.height);b.close();return canvas.toDataURL('image/jpeg',0.87).split(',')[1]}catch(_){return null}})()`);
                if(image){fs.writeFileSync(path.join(dir,name),Buffer.from(image,'base64'));lib.items[j][kind]=name;}else missing++;
            }}
            await Promise.all([worker(),worker(),worker()]);
            catalog.push(lib);console.log(lib.name,lib.total,lib.grid.length,'grid',lib.home.length,'rail',jobs.length-missing,'images',missing,'unavailable');
        }
        fs.writeFileSync(path.join(dir,'catalog.json'),JSON.stringify(catalog));
    } finally {if(c){try{await c.evaluate('delete window.__tgPreviewItems')}finally{c.close()}}run('forward','--remove','tcp:'+port);}
}
main().catch(e=>{console.error(e.message.replace(/https?:\/\/\S+/g,'[redacted]').slice(0,240));process.exitCode=1;});
