package com.fullscreenweb.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UrlNormalizerTest {
    @Test
    fun addsHttpsScheme() {
        assertEquals("https://example.com", UrlNormalizer.normalize("example.com").url)
        assertEquals("https://example.com/path?q=1", UrlNormalizer.normalize("example.com/path?q=1").url)
        assertEquals("https://example.com:8080", UrlNormalizer.normalize("example.com:8080").url)
    }

    @Test
    fun usesHttpForLoopbackHosts() {
        assertEquals("http://localhost", UrlNormalizer.normalize("localhost").url)
        assertEquals("http://localhost:3000", UrlNormalizer.normalize("localhost:3000").url)
        assertEquals("http://127.0.0.1:8080/a", UrlNormalizer.normalize("127.0.0.1:8080/a").url)
        assertEquals("http://[::1]:5173", UrlNormalizer.normalize("[::1]:5173").url)
        assertEquals("http://0.0.0.0:5000", UrlNormalizer.normalize("0.0.0.0:5000").url)
    }

    @Test
    fun keepsExistingSchemeAndCase() {
        assertEquals("HTTP://Example.com", UrlNormalizer.normalize("HTTP://Example.com").url)
        assertEquals("https://example.com", UrlNormalizer.normalize("https://example.com").url)
        assertEquals("https://example.com", UrlNormalizer.normalize("//example.com").url)
    }

    @Test
    fun trimsWhitespaceAndMatchingQuotes() {
        assertEquals("https://example.com", UrlNormalizer.normalize("  https://example.com  ").url)
        assertEquals("https://example.com", UrlNormalizer.normalize("\"https://example.com\"").url)
        assertEquals("https://example.com", UrlNormalizer.normalize("'example.com'").url)
        assertEquals("https://example.com", UrlNormalizer.normalize("\u3000example.com\u3000").url)
    }

    @Test
    fun acceptsCredentialsAndPorts() {
        assertEquals("https://user:pass@example.com:8443/x", UrlNormalizer.normalize("https://user:pass@example.com:8443/x").url)
        assertEquals("https://example.com?x=1", UrlNormalizer.normalize("example.com?x=1").url)
        assertEquals("https://example.com#top", UrlNormalizer.normalize("example.com#top").url)
    }

    @Test
    fun rejectsEmptyInput() {
        assertEquals("请输入网页地址。", UrlNormalizer.normalize("").error)
        assertEquals("请输入网页地址。", UrlNormalizer.normalize("   ").error)
        assertNull(UrlNormalizer.normalize("").url)
    }

    @Test
    fun rejectsOtherSchemes() {
        for (input in listOf(
            "mailto:test@example.com",
            "ftp://example.com/file",
            "file:///C:/a.html",
            "javascript:alert(1)",
            "data:text/html,<h1>x</h1>",
            "about:blank",
            "ws://example.com",
            "view-source:https://example.com",
        )) {
            assertEquals(input, "仅支持 http 或 https 网页。", UrlNormalizer.normalize(input).error)
        }
    }

    @Test
    fun rejectsInvalidCharactersAndSpaces() {
        assertEquals("网址不能包含空格。", UrlNormalizer.normalize("https://exa mple.com").error)
        assertEquals("网址中包含无效字符。", UrlNormalizer.normalize("https://exa\nmple.com").error)
        assertEquals("网址中包含无效字符。", UrlNormalizer.normalize("https://example.com/\u0000").error)
    }

    @Test
    fun rejectsTooLongInput() {
        val input = "https://example.com/" + "a".repeat(8200)
        assertEquals("网址过长。", UrlNormalizer.normalize(input).error)
    }

    @Test
    fun rejectsMalformedAuthority() {
        assertEquals("请输入完整的网址，例如 https://www.example.com。", UrlNormalizer.normalize("https://").error)
        assertEquals("请输入完整的网址，例如 https://www.example.com。", UrlNormalizer.normalize("https:///path").error)
        assertEquals("网址格式不正确，请检查域名。", UrlNormalizer.normalize("https://:8080").error)
        assertEquals("网址格式不正确，请检查域名。", UrlNormalizer.normalize("https://.").error)
        assertEquals("网址格式不正确，请检查域名。", UrlNormalizer.normalize("https://example.com\\x").error)
    }

    @Test
    fun isWebUrlMatchesWindowsRules() {
        assertTrue(UrlNormalizer.isWebUrl("https://example.com"))
        assertTrue(UrlNormalizer.isWebUrl("HTTP://EXAMPLE.COM"))
        assertTrue(UrlNormalizer.isWebUrl("about:blank"))
        assertTrue(UrlNormalizer.isWebUrl("file:///C:/a.html"))
        assertTrue(UrlNormalizer.isWebUrl("data:text/html,x"))
        assertFalse(UrlNormalizer.isWebUrl("ftp://example.com"))
        assertFalse(UrlNormalizer.isWebUrl("mailto:a@b.c"))
    }
}
