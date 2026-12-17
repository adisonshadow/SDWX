package com.fullscreenweb.app

import java.util.Locale

/** 与 Windows 版 src/url.cpp 的校验与补全规则保持一致。 */
data class NormalizedUrl(val url: String? = null, val error: String? = null) {
    val ok: Boolean get() = url != null
}

object UrlNormalizer {
    private val otherSchemes = listOf(
        "mailto:", "ftp:", "ftps:", "file:", "javascript:", "data:",
        "about:", "chrome:", "edge:", "ws:", "wss:", "view-source:",
    )

    fun normalize(input: String): NormalizedUrl {
        var value = trim(input)

        if (value.length >= 2) {
            val first = value.first()
            val last = value.last()
            if ((first == '"' && last == '"') || (first == '\'' && last == '\'')) {
                value = trim(value.substring(1, value.length - 1))
            }
        }

        if (value.isEmpty()) return NormalizedUrl(error = "请输入网页地址。")
        if (value.length > 8192) return NormalizedUrl(error = "网址过长。")

        for (c in value) {
            if (c < '\u0020' || c == '\u007F') return NormalizedUrl(error = "网址中包含无效字符。")
            if (c.isWhitespace() || c == '\u3000') return NormalizedUrl(error = "网址不能包含空格。")
        }

        val lower = value.lowercase(Locale.ROOT)
        if (otherSchemes.any { lower.startsWith(it) }) {
            return NormalizedUrl(error = "仅支持 http 或 https 网页。")
        }

        val hasHttp = lower.startsWith("http://")
        val hasHttps = lower.startsWith("https://")
        if (!hasHttp && !hasHttps) {
            if (value.startsWith("//")) {
                value = "https:$value"
            } else {
                val loopback = lower.startsWith("localhost") ||
                    lower.startsWith("127.0.0.1") ||
                    lower.startsWith("[::1]") ||
                    lower.startsWith("0.0.0.0")
                value = (if (loopback) "http://" else "https://") + value
            }
        }

        val schemeEnd = value.indexOf("://")
        if (schemeEnd < 0) return NormalizedUrl(error = "网址格式不正确。")
        var authority = value.substring(schemeEnd + 3)
        val authorityEnd = authority.indexOfFirst { it == '/' || it == '?' || it == '#' }
        if (authorityEnd >= 0) authority = authority.substring(0, authorityEnd)
        if (authority.isEmpty()) {
            return NormalizedUrl(error = "请输入完整的网址，例如 https://www.example.com。")
        }

        val at = authority.lastIndexOf('@')
        val hostPort = if (at == -1) authority else authority.substring(at + 1)
        if (hostPort.isEmpty() || hostPort.first() == ':' || hostPort.first() == '.' ||
            hostPort.contains('\\')
        ) {
            return NormalizedUrl(error = "网址格式不正确，请检查域名。")
        }

        return NormalizedUrl(url = value)
    }

    fun isWebUrl(value: String): Boolean {
        val lower = value.lowercase(Locale.ROOT)
        return lower.startsWith("http://") || lower.startsWith("https://") ||
            lower.startsWith("about:") || lower.startsWith("file://") ||
            lower.startsWith("data:")
    }

    private fun trim(value: String): String = value.trim { it.isWhitespace() || it == '\u3000' }
}

