package com.fullscreenweb.app

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager

object Autostart {
    fun setEnabled(context: Context, enabled: Boolean) {
        AppPrefs(context).autostartEnabled = enabled
        val component = ComponentName(context, BootReceiver::class.java)
        context.packageManager.setComponentEnabledSetting(
            component,
            if (enabled) {
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED
            } else {
                PackageManager.COMPONENT_ENABLED_STATE_DISABLED
            },
            PackageManager.DONT_KILL_APP,
        )
    }
}

