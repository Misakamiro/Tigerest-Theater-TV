package top.tigerest.theater

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

@SuppressLint("SetJavaScriptEnabled")
class WebHost(private val activity: MainActivity, val view: WebView, private val settings: SettingsStore, private val bridge: BridgeDispatcher) {
    companion object { const val ASSET_ORIGIN = "https://appassets.androidplatform.net"; const val ONBOARDING = "$ASSET_ORIGIN/assets/shared/find-webclient.html" }
    private val loader = WebViewAssetLoader.Builder().addPathHandler("/assets/",WebViewAssetLoader.AssetsPathHandler(activity)).build()
    private var script: ScriptHandler? = null
    private var configured = ""
    private val modern = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
    private var bundle = ""
    private var port: android.webkit.WebMessagePort? = null
    private var navigation = 0L
    private fun originOf(url: String?) = url?.let { runCatching { ServerAddress.origin(it.substringBefore('?').substringBefore('#')) }.getOrNull() }
    private data class Selection(val target: String, val previousAddress: String, val previousMode: String, val history: String, var started: Boolean = false, var mainUrl: String = target)
    private var selection: Selection? = null
    private var selectionError = false
    init {
        require(modern || BuildConfig.TIGEREST_TV) { "请更新 Android System WebView 后重试" }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        view.setBackgroundColor(android.graphics.Color.rgb(16,16,16))
        with(view.settings) { javaScriptEnabled = true; domStorageEnabled = true; mediaPlaybackRequiresUserGesture = false; allowFileAccess = false; allowContentAccess = true; mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE; setSupportMultipleWindows(false); userAgentString = WindowLayout.webUserAgent(userAgentString,BuildConfig.VERSION_NAME) }
        view.webViewClient = object: WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val uri=request.url
                if(BuildConfig.TIGEREST_TV && !request.isForMainFrame && request.method=="GET" && originOf(uri.toString())==configured){
                    val path=uri.path.orEmpty()
                    // Replace Emby's item controller and template at their original route, including history resumes.
                    if(path.endsWith("/item/item.js"))return WebResourceResponse("application/javascript","utf-8",activity.assets.open("catalog-detail.js"))
                    if(path.endsWith("/item/item.html"))return WebResourceResponse("text/html","utf-8",activity.assets.open("catalog-detail.html"))
                    if(path.endsWith("/tv/tv.js")||path.endsWith("/videos/videos.js")||path.endsWith("/favorites/favorites.js"))return WebResourceResponse("application/javascript","utf-8",activity.assets.open("catalog-grid-route.js"))
                    if(path.endsWith("/tv/tv.html")||path.endsWith("/videos/videos.html"))return WebResourceResponse("text/html","utf-8","<div class=\"view\"></div>".byteInputStream())
                }
                return loader.shouldInterceptRequest(uri)
            }
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if(!request.isForMainFrame) return false
                val address = request.url.toString()
                val origin = runCatching { ServerAddress.origin(address.substringBefore('?').substringBefore('#')) }.getOrNull() ?: return true
                val saved = settings.string("main","userWebClient")
                val allowed = origin == ASSET_ORIGIN || (saved.isNotBlank() && runCatching { ServerAddress.origin(saved) }.getOrNull() == origin)
                if(allowed) {
                    selection?.let { if(origin != ASSET_ORIGIN) it.mainUrl = address }
                    // A document-start script registered during this callback misses the already
                    // starting navigation. Restart it after registration when switching servers.
                    // The asset origin is already in the allowlist. Keep the
                    // current server registered so history Back/Cancel injects
                    // its bridge even when WebView skips this callback.
                    if(origin != ASSET_ORIGIN && configured != origin) { configure(origin); view.post { view.loadUrl(address) }; return true }
                    return false
                }
                if(request.url.scheme in listOf("http","https")) activity.openExternal(address)
                return true
            }
            override fun onPageStarted(view: WebView,url: String,favicon: Bitmap?) {
                navigation++; port?.close(); port = null
                selection?.let { if(url == it.target) it.started = true; if(!url.startsWith(ASSET_ORIGIN)) it.mainUrl = url }
                activity.resetTvCatalog(); bridge.pageStarted(); activity.loading(true)
            }
            override fun onPageFinished(view: WebView,url: String) {
                if(!modern && url == view.url) attachLegacy(url)
                selection?.let { pending ->
                    if(pending.started && url == view.url && runCatching { ServerAddress.origin(url.substringBefore('?').substringBefore('#')) == ServerAddress.origin(pending.target.substringBefore('?').substringBefore('#')) }.getOrDefault(false)) {
                        // Only a loaded server page becomes a remembered server.
                        if(pending.history.isNotEmpty()) runCatching { settings.set("main","knownServers",pending.history) }
                        selection = null; view.clearHistory()
                    }
                }
                DiagnosticsLog.app.record("info","WebView main document loaded"); activity.loading(false); activity.updateWindowMetrics()
            }
            override fun onReceivedError(view: WebView,request: WebResourceRequest,error: android.webkit.WebResourceError) { if(request.isForMainFrame) {
                DiagnosticsLog.app.record("error","WebView main document load failed code=${error.errorCode}")
                rollbackSelection(); activity.webError("网页加载失败（${error.errorCode}），请检查连接后重试")
            } }
            override fun onReceivedHttpError(view: WebView,request: WebResourceRequest,response: WebResourceResponse) {
                if(request.isForMainFrame) { rollbackSelection(); activity.webError("网页加载失败（HTTP ${response.statusCode}），请检查地址后重试") }
            }
            override fun onReceivedSslError(view: WebView,handler: android.webkit.SslErrorHandler,error: android.net.http.SslError) {
                handler.cancel()
                val mainUrl = selection?.mainUrl ?: view.url
                if(error.url.substringBefore('#') == mainUrl?.substringBefore('#')) { rollbackSelection(); activity.webError("服务器证书无效，请检查地址后重试") }
            }
        }
        view.webChromeClient = object: WebChromeClient() {
            override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String?, result: android.webkit.JsPromptResult): Boolean {
                if(BuildConfig.TIGEREST_TV && message == "Tigerest.TvInput") {
                    if(originOf(url) !in setOf(ASSET_ORIGIN,configured) || originOf(url) != originOf(view.url)) { result.cancel(); return true }
                    val args = runCatching { org.json.JSONArray(defaultValue) }.getOrNull()
                    activity.editServerAddress(args?.optString(0).orEmpty(),args?.optString(1)?.take(80).orEmpty().ifBlank { "输入" },args?.optBoolean(2) == true) { if(it == null) result.cancel() else result.confirm(it) }
                    return true
                }
                if(message != "Tigerest.ServerAddress") return super.onJsPrompt(view,url,message,defaultValue,result)
                if(url.substringBefore('?').substringBefore('#') != ONBOARDING) { result.cancel(); return true }
                activity.editServerAddress(defaultValue.orEmpty()) { value -> if(value == null) result.cancel() else result.confirm(value) }
                return true
            }
            override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                if(BuildConfig.DEBUG && message.message().startsWith("TGS phase ")) android.util.Log.i("TigerestWeb",message.message())
                // Server scripts can include authenticated URLs in errors. Keep diagnostics structural.
                if(BuildConfig.DEBUG && message.messageLevel() == ConsoleMessage.MessageLevel.ERROR) android.util.Log.e("TigerestWeb","Web script error at line ${message.lineNumber()}")
                if(message.messageLevel() == ConsoleMessage.MessageLevel.ERROR) DiagnosticsLog.app.record("error","WebView script error at line ${message.lineNumber()}")
                return true
            }
            override fun onShowFileChooser(webView: WebView,callback: android.webkit.ValueCallback<Array<android.net.Uri>>,params: FileChooserParams): Boolean { activity.chooseWebFile(callback,params.createIntent()); return true }
        }
    }
    private fun configure(origin: String) {
        if(configured == origin) return
        script?.remove(); if(modern && configured.isNotEmpty()) WebViewCompat.removeWebMessageListener(view,"tigerestNative")
        navigation++; port?.close(); port = null
        val allowed = setOf(ASSET_ORIGIN,origin)
        if(modern) WebViewCompat.addWebMessageListener(view,"tigerestNative",allowed) { _,message,source,isMain,reply ->
            if(isMain && source.toString().trimEnd('/') in allowed) message.data?.let { bridge.request(it,BridgeReply(reply::postMessage)) }
        }
        val bootstrap = JSONObject().put("version",BuildConfig.VERSION_NAME).put("buildNumber",listOf(BuildConfig.VERSION_CODE.toString(),BuildConfig.GIT_REVISION).filter { it.isNotEmpty() }.joinToString(" · ")).put("deviceName","${android.os.Build.MODEL} / Android").put("mode","desktop").put("userAgent",view.settings.userAgentString).put("scriptPath","$ASSET_ORIGIN/assets/shared").put("mpvConfigMode","embedded").put("mpvConfigDir","安卓应用内配置").put("settings",settings.values).put("sections",settings.sections).put("settingsDescriptions",settings.descriptions)
        val nativeFiles = listOf("serverKind.js","mpvVideoPlayer.js","mpvAudioPlayer.js","inputPlugin.js","sessionNavigationPlugin.js","communityClient.js","communityBridge.js","communitySession.js","communityAvatar.js","communityPublicClient.js","communityAccount.js","communityMessages.js","communityPlugin.js","watchTogetherClient.js","watchTogetherSync.js","watchTogether.js","jellyfinPlugin.js","connectivityHelper.js","serverHistory.js","nativeshell.js","offline.js","homeData.js","homeGallery.js","homeBackdrop.js","homeTransitions.js","homeMotion.js","onboardingTour.js","librarySearchData.js","librarySearch.js","embycompat.js","serverSkinFilter.js","webAppearance.js","ambientBackdrop.js","updatePlugin.js")
        bootstrap.put("tv",BuildConfig.TIGEREST_TV)
        if(BuildConfig.DEBUG && BuildConfig.TIGEREST_TV) bootstrap.put("tvRouteTrace",true)
        val injected = StringBuilder("(()=>{if(window!==window.top || window.__tigerestBootstrap)return;\nwindow.__tigerestBootstrap=${bootstrap};\n")
        if(BuildConfig.TIGEREST_TV) injected.append(asset("tvWebCompat.js")).append('\n')
        injected.append(asset("androidBridge.js"))
        if(BuildConfig.TIGEREST_TV) injected.append("\n;").append(asset("tvCatalog.js"))
        if(BuildConfig.TIGEREST_TV) injected.append('\n').append(asset("shared/tvPerformance.js")).append("\n;").append(asset("shared/tvEpisodes.js"))
        for(file in nativeFiles) {
            if(BuildConfig.DEBUG) injected.append("\nconsole.info('TGS phase start $file');")
            injected.append("\n;(function(){\n").append(asset("shared/$file")).append("\n}).call(window);\n")
            if(BuildConfig.DEBUG) injected.append("\nconsole.info('TGS phase done $file');")
        }
        val css = asset("androidResponsive.css") + if(BuildConfig.TIGEREST_TV) asset("shared/tvLayout.css") + asset("shared/tvPerformance.css") else ""
        injected.append("\n;(()=>{const apply=()=>{const style=document.createElement('style');style.textContent=").append(JSONObject.quote(css)).append(";document.head.appendChild(style)};if(document.head)apply();else document.addEventListener('DOMContentLoaded',apply,{once:true})})();")
        injected.append("\n").append(asset("androidResponsive.js"))
        if(BuildConfig.TIGEREST_TV) for(file in listOf("tvLayout.js","tvNavigation.js")) injected.append("\n;").append(asset("shared/$file"))
        injected.append("\nwindow.dispatchEvent(new Event('tigerest-host-ready'));")
        injected.append("\n})();")
        if(modern) script = WebViewCompat.addDocumentStartJavaScript(view,injected.toString(),allowed) else bundle = injected.toString()
        configured = origin
    }
    private fun asset(path: String) = activity.assets.open(path).bufferedReader().use { it.readText() }
    private fun attachLegacy(url: String) {
        val origin = originOf(url) ?: return
        if(origin !in setOf(ASSET_ORIGIN,configured) || port != null) return
        val epoch = navigation
        // Evaluate in the top document with a second origin check at execution time.
        val prelude = asset("tvPort.js")
        view.evaluateJavascript("(()=>{if(location.origin!==${JSONObject.quote(origin)})return false; $prelude\n;$bundle\n;return true})()") { ready ->
            if(ready != "true" || epoch != navigation || port != null || originOf(view.url) != origin) return@evaluateJavascript
            val ends = view.createWebMessageChannel()
            val host = ends[0]; port = host
            val reply = BridgeReply { if(port === host) host.postMessage(android.webkit.WebMessage(it)) }
            host.setWebMessageCallback(object: android.webkit.WebMessagePort.WebMessageCallback() {
                override fun onMessage(source: android.webkit.WebMessagePort, message: android.webkit.WebMessage) {
                    if(port === host && epoch == navigation && originOf(view.url) == origin) message.data?.let { bridge.request(it,reply) }
                }
            })
            view.postWebMessage(android.webkit.WebMessage("Tigerest.Port",arrayOf(ends[1])),android.net.Uri.parse(origin))
        }
    }
    fun open(url: String) { val origin = if(url.startsWith(ASSET_ORIGIN)) ASSET_ORIGIN else ServerAddress.origin(url.substringBefore('?').substringBefore('#')); configure(origin); view.loadUrl(url) }
    private fun moveDedicatedAddress(): Boolean {
        val moved = ServerAddress.movedDedicated(settings.string("main","userWebClient"),settings.string("main","serverConnectionMode")) ?: return false
        settings.set("main","userWebClient",moved)
        return true
    }
    fun openSaved() { moveDedicatedAddress(); val saved = settings.string("main","userWebClient"); open(saved.ifBlank { ONBOARDING }) }
    fun finishServerSelection(server: String, mode: String, target: String, history: String = ""): Boolean {
        if(selection != null || view.url?.substringBefore('?')?.substringBefore('#') != ONBOARDING) return false
        require(mode in setOf("custom","tigerest"))
        val origin = ServerAddress.origin(server)
        require(origin == ServerAddress.origin(target))
        if(history.isNotEmpty()) SettingsPolicy.validate("main","knownServers",history,"")
        selection = Selection(target,settings.string("main","userWebClient"),settings.string("main","serverConnectionMode"),history)
        settings.set("main","userWebClient",server); settings.set("main","serverConnectionMode",mode)
        configure(origin); view.loadUrl(target)
        return true
    }
    fun rollbackSelection(failed: Boolean = true): Boolean {
        val pending = selection ?: return false
        selection = null
        selectionError = failed
        settings.set("main","userWebClient",pending.previousAddress); settings.set("main","serverConnectionMode",pending.previousMode)
        configure(if(pending.previousAddress.isBlank()) ASSET_ORIGIN else ServerAddress.origin(pending.previousAddress))
        view.stopLoading()
        val history = view.copyBackForwardList()
        val chooser = (history.currentIndex downTo 0).firstOrNull { history.getItemAtIndex(it).url.startsWith(ONBOARDING) }
        view.post {
            if(chooser != null && chooser < history.currentIndex) view.goBackOrForward(chooser - history.currentIndex)
            else if(chooser == history.currentIndex) view.reload()
            else view.loadUrl("$ONBOARDING?choose=1")
        }
        return true
    }
    fun takeServerSelectionError(): Boolean = selectionError.also { selectionError = false }
    fun restore(state: android.os.Bundle) {
        // A page saved on the old address is not restored.
        if(moveDedicatedAddress()) { openSaved(); return }
        val saved = settings.string("main","userWebClient")
        configure(if(saved.isBlank()) ASSET_ORIGIN else ServerAddress.origin(saved))
        if(view.restoreState(state) == null) openSaved()
    }
    fun applySettings() { view.settings.setSupportZoom(settings.bool("main","allowBrowserZoom")); view.settings.builtInZoomControls = settings.bool("main","allowBrowserZoom"); view.settings.displayZoomControls = false }
    fun close() { navigation++; port?.close(); port = null; script?.remove(); view.destroy() }
}
