package top.tigerest.theater

import java.io.IOException
import java.security.KeyPairGenerator
import java.security.Signature
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TvStableFeedTest {
    private val base = AppUpdatePolicy.TV_REPOSITORY
    private val name = "TigerestTheater-1.0.0-android-tv.apk"
    private val keys = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
    private fun payload(repository: String = base, asset: String = name): ByteArray {
        val file = JSONObject().put("name", asset).put("state", "uploaded").put("size", 3)
            .put("digest", "sha256:" + "a".repeat(64)).put("browser_download_url", "$base/releases/download/v1.0.0/$asset")
        val release = JSONObject().put("assets", JSONArray().put(file)).put("body", "fixture").put("draft", false)
            .put("prerelease", false).put("tag_name", "v1.0.0").put("html_url", "$base/releases/tag/v1.0.0")
        return JSONObject().put("schema", 1).put("repository", repository).put("release", release).toString().toByteArray()
    }
    private fun envelope(bytes: ByteArray, signed: ByteArray = bytes): ByteArray {
        val sig = Signature.getInstance("SHA256withRSA").run { initSign(keys.private); update(signed); sign() }
        return JSONObject().put("payload", Base64.getEncoder().encodeToString(bytes))
            .put("signature", Base64.getEncoder().encodeToString(sig)).toString().toByteArray()
    }
    @Test fun signedTvReleaseIsAccepted() {
        assertEquals("v1.0.0", TvStableFeed.open(envelope(payload()), keys.public.encoded).getJSONObject(0).getString("tag_name"))
    }
    @Test fun tamperedFeedAndUntrustedSignerAreRejected() {
        val bytes = payload()
        assertThrows(IllegalArgumentException::class.java) { TvStableFeed.open(envelope(bytes + 32.toByte(), bytes), keys.public.encoded) }
        val otherKey = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair().public
        assertThrows(IllegalArgumentException::class.java) { TvStableFeed.open(envelope(bytes), otherKey.encoded) }
    }
    @Test fun validSignatureDoesNotAuthorizeAnotherRepoOrMobileApk() {
        for (bytes in listOf(payload(repository = "$base-other"), payload(asset = name.replace("-tv", "")))) {
            assertThrows(IllegalArgumentException::class.java) { TvStableFeed.open(envelope(bytes), keys.public.encoded) }
        }
    }
    @Test fun tvFeedAndApkFallBackIndependently() {
        for (path in listOf("$base/releases/latest/download/tv-stable.json", "$base/releases/download/v1.0.0/$name")) {
            val chain = AppUpdatePolicy.tvDownloadSources(path)
            val visited = mutableListOf<String>()
            val result = chain.run({ false }, { 0L }) { url ->
                visited.add(url)
                if (url == path) throw IOException("unavailable")
                "ok"
            }
            assertEquals("ok", result)
            assertEquals(listOf(path, AppUpdatePolicy.DOWNLOAD_PROXIES.first() + path), visited)
            assertTrue(chain.directOnly())
            assertEquals(path, chain.current)
        }
    }
}
