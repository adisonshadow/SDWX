package com.fullscreenweb.app

import android.content.Context

class AppPrefs(context: Context) {
    private val prefs = context.applicationContext
        .getSharedPreferences("fullscreenweb", Context.MODE_PRIVATE)

    var lastUrl: String?
        get() = prefs.getString(KEY_LAST_URL, null)?.takeIf { it.isNotBlank() }
        set(value) {
            if (value.isNullOrBlank()) {
                prefs.edit().remove(KEY_LAST_URL).apply()
            } else {
                prefs.edit().putString(KEY_LAST_URL, value).apply()
            }
        }

    var autostartEnabled: Boolean
        get() = prefs.getBoolean(KEY_AUTOSTART, false)
        set(value) {
            prefs.edit().putBoolean(KEY_AUTOSTART, value).apply()
        }

    companion object {
        private const val KEY_LAST_URL = "last_url"
        private const val KEY_AUTOSTART = "autostart"
    }
}

