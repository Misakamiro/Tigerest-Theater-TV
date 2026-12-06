package top.tigerest.theater

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.view.KeyEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.Toast
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import top.tigerest.catalog.CatalogScreen

internal class TvCatalogHost(private val activity: MainActivity,private val parent: FrameLayout,private val margin:()->Int,private val playing:()->Boolean) {
    private val http=OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build()
    private var screen: CatalogScreen?=null
    private var scope=""
    private var token=""
    private var onHome=false
    private var inAction=false
    private var target=""
    private var request=0L
    private val handler=android.os.Handler(android.os.Looper.getMainLooper())
    private val timeout=Runnable { if(inAction){cancelOpen();Toast.makeText(activity,"未能载入，请重试",Toast.LENGTH_SHORT).show()} }
    private fun endAction(){request++;inAction=false;target="";screen?.endOpening();handler.removeCallbacks(timeout)}
    private fun cancelOpen(){invoke("cancel",token);endAction();onHome=true;show()}
    private val web get()=activity.webHost.view
    private fun visible()=screen?.host?.visibility==View.VISIBLE&&!playing()
    private fun show(){
        val s=screen?:return
        val show=(onHome||inAction)&&!playing()
        s.host.visibility=if(show) View.VISIBLE else View.INVISIBLE
        web.visibility=if((show&&!inAction)||playing()) View.INVISIBLE else View.VISIBLE
        if(show&&!inAction)s.restoreFocus()
    }
    private fun invoke(method:String,vararg args:Any){val values=JSONArray(args.toList()).toString()
        web.evaluateJavascript("window.TigerestTvCatalog?.$method(...$values)",null)}
    fun message(args:JSONArray){
        val kind=args.getString(0);val t=args.getString(1)
        if(kind=="ready"){
            screen?.dismissDetailDrawer()
            val data=args.getJSONObject(2);val libs=data.getJSONArray("libs");val selected=data.getInt("selected")
            if(libs.length() !in 1..200||selected !in 0 until libs.length())return
            val origin=web.url?.toHttpUrlOrNull()?:return
            val newScope=origin.scheme+"://"+origin.host+":"+origin.port+":"+data.getString("scope")
            endAction();token=t;onHome=true
            if(scope!=newScope||screen==null){
                discard();scope=newScope
                val s=object: CatalogScreen(activity,libs,selected,margin()){
                    override fun loadImage(file:String):Bitmap?{
                        if(file.startsWith("asset:")){
                            val art=file.removePrefix("asset:");if(art !in setOf("anime","movies","series","favorites"))return null
                            return activity.assets.open("shared/home-art/$art.png").use{BitmapFactory.decodeStream(it,null,BitmapFactory.Options().apply{inSampleSize=4})}
                        }
                        val url=origin.resolve(file)?:return null
                        if(url.scheme!=origin.scheme||url.host!=origin.host||url.port!=origin.port||url.username.isNotEmpty()||url.password.isNotEmpty())return null
                        return http.newCall(Request.Builder().url(url).build()).execute().use{r->
                            if(!r.isSuccessful)null else r.body?.byteStream()?.use{BitmapFactory.decodeStream(it)}
                        }
                    }
                    override fun activate(item:JSONObject,grid:Boolean){
                        if(!visible()||inAction)return
                        target=item.getString("id");inAction=true;request++;show()
                        handler.postDelayed(timeout,15000)
                        invoke("open",token,target,grid,currentLibrary())
                    }
                    override fun calibrateDisplay(){activity.calibrateTvScreen { focusDisplayEntry() }}
                    override fun requestLibrary(index:Int,offset:Int){invoke("page",token,index,offset)}
                    override fun requestPreview(index:Int,generation:Int){invoke("preview",token,index,generation)}
                    override fun exitHome(){
                        val dialog=android.app.AlertDialog.Builder(activity).setMessage("退出大河影院？").setNegativeButton("取消",null)
                            .setPositiveButton("退出"){_,_->activity.finish()}.create()
                        dialog.show();dialog.getButton(android.app.AlertDialog.BUTTON_NEGATIVE).requestFocus()
                    }
                }
                screen=s;parent.addView(s.host,1,FrameLayout.LayoutParams(-1,-1))
            }else screen?.refreshHome(libs.getJSONObject(selected))
            if(data.optBoolean("grid"))screen?.returnGrid(data.optInt("gridIndex",-1))
            show();return
        }
        if(t!=token)return
        when(kind){
            "signedOut"->reset()
            "detailDrawer"->if(!onHome&&!inAction&&!playing()){
                screen?.openDetailDrawer(parent,{id->invoke("goGrid",id)},{
                    web.importantForAccessibility=View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
                    if(web.isShown){web.requestFocus();invoke("drawerClosed")}
                })
                if(screen?.detailDrawerActive()==true)web.importantForAccessibility=View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            }
            "detailLeaving"->screen?.dismissDetailDrawer()
            "hide"->{onHome=false;show()}
            "returning"->{if(!playing()){endAction();onHome=true;if(args.optBoolean(2))screen?.returnGrid(-1);show()}}
            "preview","previewError"->screen?.previewResult(args.getInt(2),args.getInt(3),args.optJSONArray(4)?:JSONArray(),kind=="previewError")
            "detailReady"->{if(inAction&&args.optString(2)==target){
                val generation=request
                web.postVisualStateCallback(generation,object:android.webkit.WebView.VisualStateCallback(){
                    override fun onComplete(id:Long){if(inAction&&id==request){
                        endAction();onHome=false;show();web.requestFocus()
                        web.evaluateJavascript("window.TigerestTvNav?.focusDetailAction(document.querySelector('.tgs-detail-page:not(.hide) .btnPlay'))",null)
                        if(android.animation.ValueAnimator.areAnimatorsEnabled()){
                            web.translationX=12*activity.resources.displayMetrics.density;web.alpha=.84f
                            web.animate().translationX(0f).alpha(1f).setDuration(160).start()
                        }
                    }}
                })
            }}
            "page"->screen?.appendLibrary(args.getInt(2),args.getInt(3),args.getJSONArray(5),args.getInt(4))
            "error","failedOpen"->{if(kind=="failedOpen"&&inAction)cancelOpen();Toast.makeText(activity,"未能载入，请重试",Toast.LENGTH_SHORT).show()}
        }
    }
    fun video(shown:Boolean){if(shown)screen?.dismissDetailDrawer();if(shown||!inAction)endAction();show()}
    fun setSafeMargin(percent:Int){screen?.setSafeMargin(percent)}
    fun key(e:KeyEvent):Boolean=if(screen?.detailDrawerActive()==true)screen?.dispatchKeyEvent(e)==true
        else visible()&&(if(inAction)e.keyCode in 19..23||e.keyCode==66 else screen?.dispatchKeyEvent(e)==true)
    fun back():Boolean{if(screen?.detailDrawerActive()==true){screen?.back();return true};if(!visible())return false;if(inAction)cancelOpen() else screen?.back();return true}
    private fun discard(){screen?.let{it.dismissDetailDrawer();parent.removeView(it.host);it.close()};screen=null;http.dispatcher.cancelAll()}
    fun reset(){endAction();discard();scope="";token="";onHome=false;if(!playing())web.visibility=View.VISIBLE}
}
