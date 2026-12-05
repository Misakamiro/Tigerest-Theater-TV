package top.tigerest.theater

import java.io.ByteArrayOutputStream
import java.io.InputStream

/**
 * Reads at most [limit] bytes.
 *
 * `InputStream.readNBytes` only exists from API 33, while the TV client supports
 * Android 9 (API 28), and core library desugaring does not back-fill it. Callers
 * keep the "+1" convention: reading `limit + 1` bytes and then checking the size
 * is how oversized payloads are detected.
 */
fun InputStream.readAtMost(limit: Int): ByteArray {
    require(limit >= 0) { "读取上限无效" }
    val output = ByteArrayOutputStream(minOf(limit, 64 * 1024))
    val chunk = ByteArray(64 * 1024)
    var remaining = limit
    while (remaining > 0) {
        val count = read(chunk, 0, minOf(chunk.size, remaining))
        if (count < 0) break
        if (count == 0) {
            // A stream that reports 0 must still make progress or end.
            val single = read()
            if (single < 0) break
            output.write(single)
            remaining -= 1
            continue
        }
        output.write(chunk, 0, count)
        remaining -= count
    }
    return output.toByteArray()
}
