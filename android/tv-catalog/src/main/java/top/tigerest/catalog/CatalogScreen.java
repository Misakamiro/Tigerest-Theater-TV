package top.tigerest.catalog;

import android.app.*;
import android.os.*;
import android.graphics.*;
import android.graphics.drawable.*;
import android.content.res.ColorStateList;
import android.text.TextUtils;
import android.util.LruCache;
import android.util.TypedValue;
import android.view.*;
import android.widget.*;
import org.json.*;
import java.io.*;
import java.util.Locale;
import java.util.concurrent.*;

/** Native TV navigation shared by the live client and the offline design preview. */
public abstract class CatalogScreen extends android.content.ContextWrapper {
    static final int BG=0xff101216, PANEL=0xff1c2025, WHITE=0xfffaf9f5, MUTED=0xffc3c5c5, GOLD=0xffefc375;
    final Handler main=new Handler(Looper.getMainLooper());
    final ExecutorService io=Executors.newFixedThreadPool(3);
    final LruCache<String,Bitmap> cache=new LruCache<String,Bitmap>(22*1024*1024){
        protected int sizeOf(String k,Bitmap v){return v.getByteCount();}
    };
    FrameLayout root,homePage,gridPage,stage,drawer,sheet;
    int cachedWall=-1;
    View titleMotion;
    View scrim;
    public final FrameLayout host;
    volatile boolean disposed;
    int shownHero=-1;
    boolean drawerClosing;
    private java.util.function.Consumer<String> detailPick;
    private Runnable detailDismiss;
    static final android.view.animation.DecelerateInterpolator EASE=new android.view.animation.DecelerateInterpolator();
    LinearLayout rail,menu;
    HorizontalScrollView strip;
    GridView grid;
    ImageView backdrop;
    TextView heroTitle,overview,meta,counter,gridCounter;
    JSONArray libs;
    int library,homePos,gridPos,homeFocus=-1,fromLib,fromPos,fromFocus;
    boolean inGrid;
    int W,H,X,Y,safeMargin;
    Runnable pending;
    int revision;
    int previewGeneration;
    final android.util.SparseIntArray positions=new android.util.SparseIntArray();
    FrameLayout opening;
    protected void requestPreview(int index,int generation){}
    public final int currentLibrary(){return library;}
    public final void returnGrid(int index){if(W==0){host.addOnLayoutChangeListener(new View.OnLayoutChangeListener(){public void onLayoutChange(View v,int l,int t,int r,int b,int ol,int ot,int or,int ob){if(r>l&&b>t){host.removeOnLayoutChangeListener(this);host.post(()->{if(!disposed)returnGrid(index);});}}});return;}
        int next=index>=0&&index<libs.length()?index:library;
        if(!inGrid)openLibrary(next);else if(next!=library){library=next;wall();}}
    public final void previewResult(int index,int generation,JSONArray entries,boolean failed){
        if(disposed||inGrid||homeFocus!=index||generation!=previewGeneration)return;
        JSONObject data=libs.optJSONObject(index); JSONArray railOrder=new JSONArray();
        for(int i=0;i<entries.length();i++)railOrder.put(i);
        try{JSONObject fresh=new JSONObject().put("home",railOrder).put("items",entries);
            int selected=refreshedPosition(data,fresh,positions.get(index,0));
            positions.put(library,homePos);library=index;homePos=selected;
            data.put("liveHome",entries).put("home",railOrder).put("previewFailed",failed);
        }catch(JSONException e){throw new IllegalArgumentException(e);}
        rebuildHome=true;home();
        if(entries.length()==0){meta.setText(name(index));heroTitle.setText(failed?"媒体库加载失败":"暂无作品");overview.setText("");counter.setText("0 / 0");}
        pageMotion(1);
    }
    private void focusLibrary(int index){
        homeFocus=index;int generation=++previewGeneration;if(pending!=null)main.removeCallbacks(pending);
        if(index==library&&!lib().optBoolean("previewFailed"))return;
        pending=()->{if(!inGrid&&homeFocus==index&&generation==previewGeneration)requestPreview(index,generation);};main.postDelayed(pending,250);
    }

    public CatalogScreen(Activity activity,JSONArray libraries,int selected,int margin){
        super(activity);libs=libraries;library=selected;safeMargin=margin;
        root=new FrameLayout(this);root.setBackgroundColor(BG);root.setFocusableInTouchMode(true);
        host=new FrameLayout(this);host.setBackgroundColor(BG);homePage=root;host.addView(homePage);
        gridPage=new FrameLayout(this);gridPage.setBackgroundColor(BG);gridPage.setFocusableInTouchMode(true);
        gridPage.setVisibility(View.GONE);host.addView(gridPage);
        host.addOnLayoutChangeListener((v,l,t,r,b,ol,ot,or,ob)->{
            if(!disposed&&r>l&&b>t&&(W!=r-l||H!=b-t))layoutCatalog(r-l,b-t);
        });
    }
    public final void setSafeMargin(int percent){
        if(disposed||safeMargin==percent)return;
        safeMargin=percent;if(W>0&&H>0){
            layoutCatalog(W,H);
            if(host.isShown()&&!host.hasWindowFocus()){
                host.getViewTreeObserver().addOnWindowFocusChangeListener(new ViewTreeObserver.OnWindowFocusChangeListener(){
                    public void onWindowFocusChanged(boolean focused){
                        if(!focused)return;
                        host.getViewTreeObserver().removeOnWindowFocusChangeListener(this);
                        if(!disposed&&host.isShown())restoreFocus();
                    }
                });
            }
        }
    }
    private void layoutCatalog(int width,int height){
        boolean first=W==0;
        W=width;H=height;X=W*safeMargin/100;Y=H*safeMargin/100;
        (inGrid?homePage:gridPage).setTranslationX(W);
        if(first){home();return;}
        rebuildHome=true;cachedWall=-1;
        if(!inGrid){home();return;}
        int selected=gridPos,firstVisible=grid.getFirstVisiblePosition();
        View selectedView=grid.getChildAt(selected-firstVisible);
        int top=selectedView==null?0:selectedView.getTop();
        boolean opened=drawerOpen();
        wall();
        if(list(true).length()>0){
            gridPos=Math.min(selected,list(true).length()-1);
            grid.setSelectionFromTop(gridPos,top);paintGrid();
        }
        if(opened)sidebar();
    }
    protected abstract Bitmap loadImage(String file) throws IOException;
    protected abstract void activate(JSONObject item,boolean grid);
    protected abstract void requestLibrary(int index,int offset);
    protected abstract void exitHome();
    protected void calibrateDisplay(){}
    public final void focusDisplayEntry(){
        Runnable focus=()->{if(!disposed&&!inGrid&&menu!=null&&host.isShown())menu.getChildAt(libs.length()).requestFocus();};
        if(host.hasWindowFocus()){host.post(focus);return;}
        host.getViewTreeObserver().addOnWindowFocusChangeListener(new ViewTreeObserver.OnWindowFocusChangeListener(){
            public void onWindowFocusChanged(boolean active){if(active){host.getViewTreeObserver().removeOnWindowFocusChangeListener(this);host.post(focus);}}
        });
    }
    public final void returnHome(){if(inGrid)back();}
    public final void refreshHome(JSONObject fresh){
        int index=inGrid?fromLib:library;
        JSONObject data=libs.optJSONObject(index);
        if(!data.optString("id").equals(fresh.optString("id")))return;
        int position=refreshedPosition(data,fresh,inGrid?fromPos:homePos);
        if(inGrid)fromPos=position;else homePos=position;
        // Keep paged grid indices intact; the refreshed rail owns its own items.
        try{data.put("liveHome",fresh.optJSONArray("items"));data.put("home",fresh.optJSONArray("home"));}catch(JSONException ex){throw new IllegalArgumentException(ex);}
        rebuildHome=true;if(!inGrid&&W>0)home();
    }
    static int refreshedPosition(JSONObject previous,JSONObject fresh,int pos){
        JSONArray oldItems=previous.optJSONArray("liveHome");
        if(oldItems==null)oldItems=previous.optJSONArray("items");
        JSONArray oldRail=previous.optJSONArray("home"),rail=fresh.optJSONArray("home"),items=fresh.optJSONArray("items");
        JSONObject old=oldItems.optJSONObject(oldRail.optInt(pos,-1));
        if(old!=null)for(int i=0;i<rail.length();i++){
            JSONObject row=items.optJSONObject(rail.optInt(i,-1));
            if(row!=null&&old.optString("id").equals(row.optString("id")))return i;
        }
        return Math.max(0,Math.min(pos,rail.length()-1));
    }
    private boolean rebuildHome;
    public final void restoreFocus(){
        if(grid!=null&&inGrid){if(drawerOpen())sheet.getChildAt(1+library).requestFocus();else grid.requestFocus();}
        else if(menu!=null&&rail!=null){View v=homeFocus>=0?menu.getChildAt(homeFocus):rail.getChildAt(homePos);if(v!=null)v.requestFocus();}
    }
    public final void appendLibrary(int index,int offset,JSONArray batch,int total){
        if(disposed||!inGrid||index!=library||offset!=list(true).length())return;
        JSONObject data=lib();JSONArray items=data.optJSONArray("items"),entries=list(true);
        for(int i=0;i<batch.length();i++){entries.put(items.length());items.put(batch.optJSONObject(i));}
        try{data.put("total",total);}catch(JSONException ex){throw new IllegalArgumentException(ex);}
        ((BaseAdapter)grid.getAdapter()).notifyDataSetChanged();
        // An empty GridView cannot take focus when the page first opens.
        if(offset==0&&entries.length()>0&&gridPage.isFocused()&&grid.isShown()&&!drawerOpen())grid.requestFocus();
        paintGrid();
    }
    int dp(float n){return Math.round(n*getResources().getDisplayMetrics().density);}
    JSONObject lib(){return libs.optJSONObject(library);}
    JSONArray list(boolean wall){return lib().optJSONArray(wall?"grid":"home");}
    JSONObject item(boolean wall,int pos){JSONArray items=!wall?lib().optJSONArray("liveHome"):null;return (items==null?lib().optJSONArray("items"):items).optJSONObject(list(wall).optInt(pos));}
    TextView text(String s,int sp,int color,boolean bold){
        TextView t=new TextView(this);t.setText(s);t.setTextSize(TypedValue.COMPLEX_UNIT_SP,sp);t.setTextColor(color);
        t.setIncludeFontPadding(false);t.setGravity(Gravity.CENTER_VERTICAL);t.setMaxLines(1);t.setEllipsize(TextUtils.TruncateAt.END);
        if(bold)t.setTypeface(Typeface.DEFAULT,Typeface.BOLD);return t;
    }
    GradientDrawable shape(int color,int stroke){
        GradientDrawable d=new GradientDrawable();d.setColor(color);d.setCornerRadius(dp(4));
        if(stroke!=0)d.setStroke(dp(3),stroke);return d;
    }
    void place(FrameLayout parent,View v,int x,int y,int w,int h){
        FrameLayout.LayoutParams lp=new FrameLayout.LayoutParams(w,h);lp.leftMargin=x;lp.topMargin=y;parent.addView(v,lp);
    }
    ImageView pic(){ImageView v=new ImageView(this);v.setScaleType(ImageView.ScaleType.CENTER_CROP);v.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);return v;}
    void image(ImageView v,String file,boolean keep,Runnable done){
        Object tag=new Object();v.setTag(tag);
        Bitmap hit=file.isEmpty()?null:cache.get(file);
        if(hit!=null || file.isEmpty()){v.setImageBitmap(hit);if(done!=null)done.run();return;}
        if(!keep)v.setImageDrawable(null);
        io.execute(()->{if(v.getTag()!=tag)return;Bitmap bitmap=cache.get(file);
            if(bitmap==null)try{
                bitmap=loadImage(file);if(bitmap!=null&&!disposed)cache.put(file,bitmap);
            }catch(IOException ignored){}
            Bitmap result=bitmap;main.post(()->{if(v.getTag()==tag&&!disposed){v.setImageBitmap(result);if(done!=null)done.run();}});
        });
    }
    void shade(FrameLayout p,GradientDrawable.Orientation o,int... colors){
        View s=new View(this);s.setBackground(new GradientDrawable(o,colors));place(p,s,0,0,-1,-1);
    }
    String join(String... parts){StringBuilder s=new StringBuilder();for(String p:parts)if(!p.isEmpty()){if(s.length()>0)s.append("  ·  ");s.append(p);}return s.toString();}
    String name(int i){return libs.optJSONObject(i).optString("name");}
    void switchPage(FrameLayout next){
        revision++;if(pending!=null)main.removeCallbacks(pending);
        if(detailDrawerActive())dismissDetailDrawer();
        if(drawer!=null){sheet.animate().cancel();scrim.animate().cancel();root.removeView(drawer);drawer=null;sheet=null;scrim=null;}
        drawerClosing=false;
        if(titleMotion!=null){titleMotion.animate().cancel();titleMotion.setAlpha(1);titleMotion.setTranslationX(0);}
        if(root!=next){
            // Keep the inactive page's recorded drawing commands, outside the clipped host.
            root.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            root.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
            root.setFocusable(false);
            root.setTranslationX(W);
            root=next;
            root.setVisibility(View.VISIBLE);
            root.setTranslationX(0);
            root.setFocusableInTouchMode(true);
            root.setDescendantFocusability(ViewGroup.FOCUS_BEFORE_DESCENDANTS);
            root.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
        }
        root.requestFocus();
    }
    void pageMotion(int direction){
        if(!android.animation.ValueAnimator.areAnimatorsEnabled())return;
        titleMotion=root;titleMotion.setTranslationX(dp(16)*direction);titleMotion.setAlpha(.78f);
        titleMotion.animate().translationX(0).alpha(1).setDuration(160).setInterpolator(EASE).start();
    }
    void home(){
        boolean returning=inGrid;int focus=homeFocus,restorePos=homePos;
        switchPage(homePage);inGrid=false;
        if(rebuildHome){homePage.removeAllViews();homePos=Math.max(0,Math.min(restorePos,list(false).length()-1));homeFocus=focus;shownHero=-1;rebuildHome=false;}
        else if(returning){
            if(focus>=0)menu.getChildAt(focus).requestFocus();else if(rail.getChildCount()>0)rail.getChildAt(restorePos).requestFocus();
            if(rail.getChildCount()>0)showHero(restorePos);
            pageMotion(-1);return;
        }
        int sidebar=(W-2*X)*17/100,gap=dp(20),left=X+sidebar+gap,width=W-left-X;
        int top=Y+dp(46),bottom=H-Y,railHeight=Math.min(H*23/100,dp(168)),railY=bottom-railHeight,stageH=railY-dp(42)-top;
        place(root,text("大河影院",24,WHITE,true),X,Y,sidebar,dp(34));
        TextView cap=text("TIGEREST  /  THEATER",11,MUTED,true);cap.setGravity(Gravity.RIGHT|Gravity.CENTER_VERTICAL);
        place(root,cap,left,Y,width,dp(34));
        place(root,text("我的媒体",15,MUTED,true),X,top,sidebar,dp(23));
        menu=new LinearLayout(this);menu.setOrientation(1);place(root,menu,X,top+dp(31),sidebar,bottom-top-dp(31));
        int tileH=Math.min(dp(89),(bottom-top-dp(75))/Math.max(1,libs.length())-dp(10));
        for(int i=0;i<libs.length();i++){
            final int index=i;FrameLayout tile=new FrameLayout(this);tile.setFocusable(true);tile.setClipToOutline(true);
            tile.setBackground(shape(PANEL,0));ImageView img=pic();place(tile,img,0,0,-1,-1);
            image(img,libs.optJSONObject(i).optString("art","library-"+i+".jpg"),false,null);shade(tile,GradientDrawable.Orientation.LEFT_RIGHT,0xd9111419,0x39111419);
            place(tile,text(name(i),19,WHITE,true),dp(15),dp(6),sidebar-dp(28),tileH-dp(12));
            if(i==library){View marker=new View(this);marker.setBackgroundColor(GOLD);place(tile,marker,dp(4),tileH/4,dp(3),tileH/2);}
            tile.setContentDescription(name(i));tile.setOnFocusChangeListener((v,f)->{v.setForeground(f?shape(0,WHITE):null);if(f)focusLibrary(index);});
            tile.setOnClickListener(v->openLibrary(index));LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(-1,tileH);lp.bottomMargin=dp(10);menu.addView(tile,lp);
        }
        TextView display=text("显示区域",16,MUTED,false);display.setFocusable(true);display.setPadding(dp(14),0,0,0);
        display.setOnFocusChangeListener((v,f)->{v.setBackground(f?shape(PANEL,WHITE):null);if(f)homeFocus=libs.length();});
        display.setOnClickListener(v->calibrateDisplay());menu.addView(display,new LinearLayout.LayoutParams(-1,dp(40)));
        stage=new FrameLayout(this);stage.setBackground(shape(PANEL,0));stage.setClipToOutline(true);place(root,stage,left,top,width,stageH);
        stage.setLayerType(View.LAYER_TYPE_HARDWARE,null);
        backdrop=pic();place(stage,backdrop,0,0,-1,-1);
        shade(stage,GradientDrawable.Orientation.BOTTOM_TOP,0xf5090b0d,0xac090c10,0x00000000,0x00000000);
        meta=text("",14,GOLD,true);heroTitle=text("",34,WHITE,true);overview=text("",15,WHITE,false);overview.setMaxLines(2);
        int inset=dp(22);place(stage,meta,inset,stageH-dp(134),width-inset*2,dp(22));
        place(stage,heroTitle,inset,stageH-dp(111),width-inset*2,dp(49));
        place(stage,overview,inset,stageH-dp(61),width-inset*2,dp(46));
        place(root,text(name(library)+"  /  "+lib().optString("railTitle","媒体精选"),19,WHITE,true),left,railY-dp(38),width*2/3,dp(32));
        counter=text("",14,MUTED,false);counter.setGravity(Gravity.RIGHT|Gravity.CENTER_VERTICAL);place(root,counter,left+width/2,railY-dp(38),width/2,dp(32));
        strip=new HorizontalScrollView(this);strip.setFocusable(false);strip.setHorizontalScrollBarEnabled(false);strip.setSmoothScrollingEnabled(false);
        rail=new LinearLayout(this);strip.addView(rail);place(root,strip,left,railY,width,railHeight);
        for(int i=0;i<list(false).length();i++){
            final int pos=i;JSONObject it=item(false,i);FrameLayout tile=new FrameLayout(this);tile.setBackground(shape(PANEL,0));tile.setClipToOutline(true);
            ImageView img=pic();place(tile,img,0,0,-1,-1);image(img,it.optString("poster"),false,null);
            int cw=(railHeight*2)/3;
            View tint=new View(this);tint.setBackground(new GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP,new int[]{0xf0101216,0}));place(tile,tint,0,railHeight-dp(42),cw,dp(42));
            place(tile,text(it.optString("name"),12,WHITE,true),dp(6),railHeight-dp(28),cw-dp(12),dp(20));
            if(it.optInt("progress")>0){View prog=new View(this);prog.setBackgroundColor(GOLD);place(tile,prog,dp(5),railHeight-dp(5),(cw-dp(10))*it.optInt("progress")/100,dp(2));}
            tile.setFocusable(true);tile.setContentDescription(it.optString("name"));tile.setOnClickListener(v->detail(false,pos));
            tile.setOnFocusChangeListener((v,f)->{v.setForeground(f?shape(0,WHITE):null);if(f){homeFocus=-1;homePos=pos;
                HorizontalScrollView row=strip;row.post(()->{if(v.isFocused()&&row.isAttachedToWindow()){int x=Math.max(0,v.getLeft()-(row.getWidth()-v.getWidth())/2);if(android.animation.ValueAnimator.areAnimatorsEnabled())row.smoothScrollTo(x,0);else row.scrollTo(x,0);}});
                schedulePreview(pos);}});
            LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(cw,-1);lp.rightMargin=dp(12);rail.addView(tile,lp);
        }
        if(rail.getChildCount()>0){showHero(homePos);if(homeFocus<0)rail.getChildAt(homePos).requestFocus();else menu.getChildAt(homeFocus).requestFocus();}
        else {menu.getChildAt(homeFocus>=0?homeFocus:library).requestFocus();meta.setText(name(library));heroTitle.setText("暂无作品");}
    }
    void schedulePreview(int pos){if(pending!=null)main.removeCallbacks(pending);revision++;backdrop.setTag(null);pending=()->showHero(pos);main.postDelayed(pending,250);}
    void showHero(int pos){if(pos==shownHero&&backdrop.getDrawable()!=null)return;final int ticket=++revision;JSONObject it=item(false,pos);
        image(backdrop,it.optString("hero",it.optString("poster")),true,()->{if(ticket!=revision||inGrid)return;
            if(shownHero>=0&&shownHero!=pos&&android.animation.ValueAnimator.areAnimatorsEnabled()){backdrop.animate().cancel();backdrop.setAlpha(.65f);backdrop.animate().alpha(1f).setDuration(150).start();}
            shownHero=pos;meta.setText(join(name(library),it.optString("year"),it.optString("genre"),it.optString("episode")));
            heroTitle.setText(it.optString("name"));overview.setText(it.optString("overview"));
            counter.setText(String.format(Locale.ROOT,"%02d  /  %02d",pos+1,list(false).length()));});}
    void openLibrary(int index){fromLib=library;fromPos=homePos;fromFocus=homeFocus;library=index;gridPos=0;wall();}
    void wall(){
        switchPage(gridPage);inGrid=true;gridPos=0;
        if(cachedWall==library){grid.requestFocus();if(grid.getSelectedItemPosition()!=0)grid.setSelectionFromTop(0,0);paintGrid();pageMotion(1);if(list(true).length()==0)requestLibrary(library,0);return;}
        gridPage.removeAllViews();cachedWall=library;
        int width=W-2*X,gap=dp(17);int cell=(width-4*gap)/5;
        place(root,text("媒体库   /   "+name(library),25,WHITE,true),X,Y,width*2/3,dp(40));
        gridCounter=text("",15,MUTED,false);gridCounter.setGravity(Gravity.RIGHT|Gravity.CENTER_VERTICAL);
        place(root,gridCounter,X+width*2/3,Y,width/3,dp(40));
        View rule=new View(this);rule.setBackgroundColor(0xff454543);place(root,rule,X,Y+dp(46),width,dp(1));
        grid=new GridView(this);grid.setNumColumns(5);grid.setStretchMode(GridView.STRETCH_COLUMN_WIDTH);grid.setColumnWidth(cell);
        grid.setHorizontalSpacing(gap);grid.setVerticalSpacing(dp(12));grid.setPadding(dp(3),dp(3),dp(3),dp(3));
        grid.setSelector(new android.graphics.drawable.ColorDrawable(0));grid.setVerticalScrollBarEnabled(false);
        place(root,grid,X,Y+dp(59),width,H-Y*2-dp(59));
        final JSONArray entries=list(true),items=lib().optJSONArray("items");
        grid.setAdapter(new BaseAdapter(){
            public int getCount(){return entries.length();}public JSONObject getItem(int p){return items.optJSONObject(entries.optInt(p));}public long getItemId(int p){return p;}
            public View getView(int p,View reused,ViewGroup parent){
                Card card=reused==null?new Card(cell):(Card)reused;
                card.bind(getItem(p),p);return card;
            }
        });
        grid.setOnItemClickListener((p,v,i,id)->detail(true,i));
        grid.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener(){
            public void onNothingSelected(AdapterView<?> p){}
            public void onItemSelected(AdapterView<?> p,View v,int i,long id){if(inGrid&&p==grid&&p.isAttachedToWindow()){gridPos=i;paintGrid();}}
        });
        grid.requestFocus();grid.setSelection(gridPos);paintGrid();pageMotion(1);
        if(entries.length()==0)requestLibrary(library,0);
    }
    final class Card extends FrameLayout{
        final ImageView img;
        final android.text.TextPaint titlePaint=cardPaint(15,WHITE,true),yearPaint=cardPaint(12,MUTED,false);
        final int artHeight,textWidth,inset=dp(2);
        android.text.StaticLayout titleLine,yearLine;
        JSONObject bound;boolean marked;
        Card(int cell){super(CatalogScreen.this);int w=cell-dp(2),h=w*3/2;
            artHeight=h;textWidth=Math.max(1,w-dp(4));setLayoutParams(new AbsListView.LayoutParams(-1,h+dp(44)));
            img=pic();img.setBackground(shape(PANEL,0));img.setClipToOutline(true);place(this,img,0,0,-1,h);}
        android.text.TextPaint cardPaint(int sp,int color,boolean bold){
            android.text.TextPaint p=new android.text.TextPaint(Paint.ANTI_ALIAS_FLAG|Paint.SUBPIXEL_TEXT_FLAG);
            p.setTextSize(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP,sp,getResources().getDisplayMetrics()));
            p.setTypeface(bold?Typeface.DEFAULT_BOLD:Typeface.DEFAULT);p.setColor(color);return p;
        }
        android.text.StaticLayout line(String s,android.text.TextPaint paint){
            return android.text.StaticLayout.Builder.obtain(s,0,s.length(),paint,textWidth)
                .setIncludePad(false).setMaxLines(1).setEllipsize(TextUtils.TruncateAt.END).build();
        }
        void bind(JSONObject it,int p){if(bound!=it){bound=it;String name=it.optString("name"),year=it.optString("year");
            titleLine=line(name,titlePaint);yearLine=line(year,yearPaint);setContentDescription(join(name,year));invalidate();
            image(img,it.optString("poster"),false,null);}mark(!drawerOpen()&&p==gridPos);}
        void mark(boolean yes){if(marked==yes)return;marked=yes;img.setForeground(yes?shape(0,WHITE):null);titlePaint.setColor(yes?GOLD:WHITE);invalidate();}
        void drawLine(Canvas c,android.text.StaticLayout line,int center){
            if(line==null)return;int save=c.save();c.translate(inset,artHeight+center-line.getHeight()/2);line.draw(c);c.restoreToCount(save);
        }
        @Override protected void dispatchDraw(Canvas c){super.dispatchDraw(c);drawLine(c,titleLine,dp(14));drawLine(c,yearLine,dp(33));}
    }
    void paintGrid(){int total=lib().optInt("total",list(true).length());String status=(total==0?0:gridPos+1)+"  /  "+total+" 部作品";
        if(!status.contentEquals(gridCounter.getText()))gridCounter.setText(status);
        for(int j=0;j<grid.getChildCount();j++)((Card)grid.getChildAt(j)).mark(!drawerOpen()&&grid.getFirstVisiblePosition()+j==gridPos);}
    boolean drawerOpen(){return drawer!=null&&!drawerClosing;}
    void sidebar(){
        sidebar(root);
    }
    public final boolean detailDrawerActive(){return detailDismiss!=null;}
    public final void openDetailDrawer(FrameLayout parent,java.util.function.Consumer<String> pick,Runnable dismiss){
        if(disposed||drawer!=null||W==0)return;
        detailPick=pick;detailDismiss=dismiss;sidebar(parent);
    }
    public final void dismissDetailDrawer(){
        if(!detailDrawerActive())return;
        sheet.animate().cancel();scrim.animate().cancel();
        ((ViewGroup)drawer.getParent()).removeView(drawer);
        drawer=null;sheet=null;scrim=null;drawerClosing=false;
        Runnable dismiss=detailDismiss;detailDismiss=null;detailPick=null;dismiss.run();
    }
    void sidebar(FrameLayout parent){
        if(drawerOpen())return;
        if(drawer!=null){drawerMotion(true);return;}
        drawer=new FrameLayout(this);drawer.setClickable(true);place(parent,drawer,0,0,-1,-1);
        scrim=new View(this);scrim.setBackgroundColor(0x94000000);scrim.setAlpha(0);place(drawer,scrim,0,0,-1,-1);
        if(detailDrawerActive())scrim.setOnClickListener(v->closeDrawer());
        sheet=new FrameLayout(this);sheet.setBackgroundColor(0xff1a1d21);int sw=Math.max(dp(238),W/4);place(drawer,sheet,0,0,sw,-1);
        sheet.setTranslationX(-sw);
        place(sheet,text("我的媒体",24,WHITE,true),X,Y,sw-X-dp(12),dp(50));
        for(int i=0;i<libs.length();i++){final int ix=i;TextView option=text(name(i),18,i==library?GOLD:WHITE,true);option.setPadding(dp(13),0,0,0);
            option.setFocusable(true);option.setOnFocusChangeListener((v,f)->v.setBackground(f?shape(0xff30353a,WHITE):null));
            option.setOnClickListener(v->{
                if(detailPick!=null){java.util.function.Consumer<String> pick=detailPick;
                    String id=libs.optJSONObject(ix).optString("id");dismissDetailDrawer();pick.accept(id);return;}
                library=ix;gridPos=0;wall();
            });place(sheet,option,X,Y+dp(66+i*51),sw-X-dp(16),dp(44));}
        drawerMotion(true);}
    void closeDrawer(){drawerMotion(false);}
    void drawerMotion(boolean open){
        final FrameLayout overlay=drawer;
        drawerClosing=!open;sheet.animate().cancel();scrim.animate().cancel();
        overlay.setDescendantFocusability(open?ViewGroup.FOCUS_AFTER_DESCENDANTS:ViewGroup.FOCUS_BLOCK_DESCENDANTS);
        overlay.setImportantForAccessibility(open?View.IMPORTANT_FOR_ACCESSIBILITY_AUTO:View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        if(open)sheet.getChildAt(1+library).requestFocus();else if(!detailDrawerActive()){grid.requestFocus();grid.setSelection(gridPos);}
        if(!detailDrawerActive())paintGrid();
        float x=open?0:-sheet.getLayoutParams().width,alpha=open?1:0;
        Runnable finish=()->{if(!open&&drawerClosing&&drawer==overlay){
            if(detailDrawerActive()){dismissDetailDrawer();return;}
            root.removeView(overlay);drawer=null;sheet=null;scrim=null;drawerClosing=false;}};
        if(!android.animation.ValueAnimator.areAnimatorsEnabled()){sheet.setTranslationX(x);scrim.setAlpha(alpha);finish.run();return;}
        long duration=open?190:160;
        scrim.animate().alpha(alpha).setDuration(duration).setInterpolator(EASE).start();
        sheet.animate().translationX(x).setDuration(duration).setInterpolator(EASE).withEndAction(finish).start();
    }
    public final void endOpening(){if(opening!=null){host.removeView(opening);opening=null;}}
    void detail(boolean wall,int pos){
        JSONObject selected=item(wall,pos);if(selected==null||opening!=null)return;
        View tile=wall?grid.getChildAt(pos-grid.getFirstVisiblePosition()):rail.getChildAt(pos);
        opening=new FrameLayout(this);opening.setBackgroundColor(BG);host.addView(opening,new FrameLayout.LayoutParams(-1,-1));
        // Match the detail header and its 12dp poster gap on the TV layout.
        int w=Math.round(W*.1375f),h=Math.round(W*.20625f),top=Y+dp(86),left=X;
        ImageView cover=pic();cover.setBackground(shape(PANEL,0));place(opening,cover,left,top,w,h);
        ImageView src=tile instanceof Card?((Card)tile).img:tile instanceof FrameLayout?(ImageView)((FrameLayout)tile).getChildAt(0):null;
        if(src!=null&&src.getDrawable()!=null)cover.setImageDrawable(src.getDrawable());else image(cover,selected.optString("poster"),false,null);
        TextView label=text(selected.optString("name"),29,WHITE,true);label.setMaxLines(2);place(opening,label,left+w+dp(24),top,W-X-left-w-dp(24),dp(92));
        if(src!=null&&android.animation.ValueAnimator.areAnimatorsEnabled()){
            int[] a=new int[2],b=new int[2];src.getLocationOnScreen(a);host.getLocationOnScreen(b);
            cover.setPivotX(0);cover.setPivotY(0);cover.setTranslationX(a[0]-b[0]-left);cover.setTranslationY(a[1]-b[1]-top);
            cover.setScaleX((float)src.getWidth()/w);cover.setScaleY((float)src.getHeight()/h);
            cover.animate().translationX(0).translationY(0).scaleX(1).scaleY(1).setDuration(200).setInterpolator(EASE).start();
            label.setAlpha(0);label.animate().alpha(1).setDuration(180).start();
        }
        activate(selected,wall);
    }
    public boolean dispatchKeyEvent(KeyEvent e){
        if(root==null||libs==null)return false;int k=e.getKeyCode();
        boolean dir=k>=19&&k<=22,ok=k==23||k==66;if(!dir&&!ok)return false;
        if(e.getAction()!=KeyEvent.ACTION_DOWN)return true;if(ok&&e.getRepeatCount()>0)return true;
        if(detailDrawerActive()&&drawerClosing)return true;
        if(drawerOpen()){if(k==22){closeDrawer();return true;}if(k==21)return true;View v=drawer.findFocus();if(ok&&v!=null)v.performClick();
            else if(k==19||k==20){View n=v==null?null:v.focusSearch(k==19?View.FOCUS_UP:View.FOCUS_DOWN);if(n!=null&&n.getParent()==v.getParent())n.requestFocus();}return true;}
        if(!inGrid){if(menu==null||rail==null)return true;
            if(homeFocus>=0){int f=homeFocus;if(ok){if(f==libs.length())calibrateDisplay();else openLibrary(f);}else if(k==19||k==20)menu.getChildAt(Math.max(0,Math.min(menu.getChildCount()-1,f+(k==19?-1:1)))).requestFocus();
                else if(k==22&&rail.getChildCount()>0)rail.getChildAt(homePos).requestFocus();}
            else if(ok)detail(false,homePos);else if(k==21&&homePos==0)menu.getChildAt(library).requestFocus();
            else if(k==21||k==22)rail.getChildAt(Math.max(0,Math.min(rail.getChildCount()-1,homePos+(k==21?-1:1)))).requestFocus();
            return true;}
        int n=list(true).length();if(n==0){if(k==21)sidebar();else if(ok)requestLibrary(library,0);return true;}if(ok){detail(true,gridPos);return true;}
        if(gridPos+15>=n&&n<lib().optInt("total",n))requestLibrary(library,n);
        if(k==21&&gridPos%5==0){sidebar();return true;}
        int to=gridPos;if(k==22&&gridPos%5!=4&&to+1<n)to++;if(k==21)to--;if(k==20&&to+5<n)to+=5;if(k==19&&to>=5)to-=5;
        if(to!=gridPos){gridPos=to;if(k==19||k==20){int h=grid.getChildCount()==0?grid.getHeight()/2:grid.getChildAt(0).getHeight();
                int previous=grid.getFirstVisiblePosition();
                View first=grid.getChildAt(0);int oldTop=first==null?0:first.getTop();
                grid.setSelectionFromTop(to,Math.max(0,(grid.getHeight()-h)/2));
                final GridView moving=grid; final int selected=to;
                moving.getViewTreeObserver().addOnPreDrawListener(new ViewTreeObserver.OnPreDrawListener(){
                    public boolean onPreDraw(){moving.getViewTreeObserver().removeOnPreDrawListener(this);
                        if(inGrid&&moving==grid&&selected==gridPos&&android.animation.ValueAnimator.areAnimatorsEnabled()&&moving.getChildCount()>0){
                            int shift=(moving.getFirstVisiblePosition()/5-previous/5)*(h+moving.getVerticalSpacing())+oldTop-moving.getChildAt(0).getTop();
                            for(int i=0;i<moving.getChildCount();i++){View child=moving.getChildAt(i);child.animate().cancel();
                                child.setTranslationY(Math.max(-dp(40),Math.min(dp(40),shift)));child.animate().translationY(0).setInterpolator(EASE).setDuration(130).start();}
                        }return true;}
                });}else grid.setSelection(to);paintGrid();}
        return true;
    }
    public void back(){if(drawerOpen())closeDrawer();else if(detailDrawerActive())return;else if(inGrid){library=fromLib;homePos=fromPos;homeFocus=fromFocus;home();}else exitHome();}
    public void close(){disposed=true;if(titleMotion!=null)titleMotion.animate().cancel();main.removeCallbacksAndMessages(null);io.shutdownNow();cache.evictAll();}
}
