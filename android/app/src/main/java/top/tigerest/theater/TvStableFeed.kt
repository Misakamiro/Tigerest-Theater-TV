package top.tigerest.theater

import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

object TvStableFeed {
    fun open(raw: ByteArray, publicKey: ByteArray): JSONArray {
        require(raw.size in 1..131072)
        val envelope = JSONObject(raw.toString(Charsets.UTF_8))
        val payload = Base64.getDecoder().decode(envelope.getString("payload"))
        val signature = Base64.getDecoder().decode(envelope.getString("signature"))
        val verifier = Signature.getInstance("SHA256withRSA")
        verifier.initVerify(KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(publicKey)))
        verifier.update(payload)
        require(verifier.verify(signature)) { "TV 更新清单签名无效" }
        val manifest = JSONObject(payload.toString(Charsets.UTF_8))
        require(manifest.getInt("schema") == 1 && manifest.getString("repository") == AppUpdatePolicy.TV_REPOSITORY)
        val releases = JSONArray().put(manifest.getJSONObject("release"))
        require(AppUpdatePolicy.select(releases, "0.0.0", true) != null) { "TV 更新清单内容无效" }
        return releases
    }
}
