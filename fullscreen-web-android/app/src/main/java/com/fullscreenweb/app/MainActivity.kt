package com.fullscreenweb.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.widget.doAfterTextChanged
import java.util.Locale

class MainActivity : AppCompatActivity() {
    private lateinit var prefs: AppPrefs

    private lateinit var root: FrameLayout
    private lateinit var toolbarContainer: View
    private lateinit var urlBar: View
    private lateinit var urlIcon: ImageView
    private lateinit var urlText: TextView
    private lateinit var backButton: ImageButton
    private lateinit var forwardButton: ImageButton
    private lateinit var reloadButton: ImageButton
    private lateinit var fullscreenButton: ImageButton
    private lateinit var autostartButton: ImageButton
    private lateinit var webContainer: View
    private lateinit var webView: WebView
    private lateinit var progressBar: ProgressBar
    private lateinit var startScreen: View
    private lateinit var startInput: EditText
    private lateinit var startError: TextView
    private lateinit var startOpenButton: Button
    private lateinit var customViewContainer: FrameLayout
    private lateinit var fullscreenHint: View

    private val handler = Handler(Looper.getMainLooper())
    private var hintHideRunnable: Runnable? = null
    private var isFullscreen = false
    private var fullscreenFromPage = false
    private var pageFullscreen = false
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var hintArmed = false
    private var started = false
    private var filePathCallback: ValueCallback<Array<Uri>>? = null

    private val fileChooserLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val callback = filePathCallback
            filePathCallback = null
            if (callback == null) return@registerForActivityResult
            val uris = if (result.resultCode == RESULT_OK) {
                WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
            } else {
                null
            }
            callback.onReceiveValue(uris)
        }

    private val backCallback = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            when {
                pageFullscreen -> leavePageFullscreen(notifyWebView = true)
                isFullscreen -> exitFullscreen()
                started && webView.canGoBack() -> webView.goBack()
                else -> finish()
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = AppPrefs(this)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        setContentView(R.layout.activity_main)
        bindViews()
        applyWindowInsets()
        setupWebView()
        setupListeners()
        onBackPressedDispatcher.addCallback(this, backCallback)
        setLightSystemBars(true)
        updateAutostartButton()
        updateNavButtons()

        val savedUrl = savedInstanceState?.getString(KEY_CURRENT_URL)
        val intentUrl = urlFromIntent(intent)
        val initialUrl = intentUrl ?: savedUrl ?: prefs.lastUrl
        if (!initialUrl.isNullOrBlank()) {
            openUrl(initialUrl)
        } else {
            showStartScreen()
        }

        val wantFullscreen = intent.getBooleanExtra(EXTRA_FULLSCREEN, false) ||
            savedInstanceState?.getBoolean(KEY_FULLSCREEN) == true
        if (wantFullscreen && !initialUrl.isNullOrBlank()) {
            enterFullscreen(showHint = false)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val url = urlFromIntent(intent)
        if (url != null) {
            openUrl(url)
            if (intent.getBooleanExtra(EXTRA_FULLSCREEN, false)) {
                enterFullscreen(showHint = false)
            }
        } else if (!started) {
            prefs.lastUrl?.let { openUrl(it) }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(KEY_CURRENT_URL, webView.url ?: prefs.lastUrl)
        outState.putBoolean(KEY_FULLSCREEN, isFullscreen)
    }

    private fun bindViews() {
        root = findViewById(R.id.root)
        toolbarContainer = findViewById(R.id.toolbarContainer)
        urlBar = findViewById(R.id.urlBar)
        urlIcon = findViewById(R.id.urlIcon)
        urlText = findViewById(R.id.urlText)
        backButton = findViewById(R.id.backButton)
        forwardButton = findViewById(R.id.forwardButton)
        reloadButton = findViewById(R.id.reloadButton)
        fullscreenButton = findViewById(R.id.fullscreenButton)
        autostartButton = findViewById(R.id.autostartButton)
        webContainer = findViewById(R.id.webContainer)
        webView = findViewById(R.id.webView)
        progressBar = findViewById(R.id.progressBar)
        startScreen = findViewById(R.id.startScreen)
        startInput = findViewById(R.id.startInput)
        startError = findViewById(R.id.startError)
        startOpenButton = findViewById(R.id.startOpenButton)
        customViewContainer = findViewById(R.id.customViewContainer)
        fullscreenHint = findViewById(R.id.fullscreenHint)
    }

    private fun applyWindowInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            if (isFullscreen) {
                v.setPadding(0, 0, 0, 0)
            } else {
                val bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
                )
                val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
                v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            }
            insets
        }
        ViewCompat.requestApplyInsets(root)
    }

    private fun setLightSystemBars(light: Boolean) {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = light
        controller.isAppearanceLightNavigationBars = light
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        webView.setBackgroundColor(ContextCompat.getColor(this, R.color.surface))
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            useWideViewPort = true
            loadWithOverviewMode = true
            saveFormData = true
            setSupportMultipleWindows(false)
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url ?: return false
                val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return false
                if (scheme in INTERNAL_SCHEMES) return false
                openExternal(uri)
                return true
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (url != null) {
                    updateAddress(url)
                    if (url.startsWith("http://", true) || url.startsWith("https://", true)) {
                        prefs.lastUrl = url
                    }
                }
                updateNavButtons()
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (url != null) updateAddress(url)
                progressBar.visibility = View.GONE
                updateNavButtons()
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                if (url != null) updateAddress(url)
                updateNavButtons()
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress in 1..99) {
                    progressBar.progress = newProgress
                    progressBar.visibility = View.VISIBLE
                } else {
                    progressBar.visibility = View.GONE
                }
            }

            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (view == null || callback == null) return
                if (customView != null) {
                    callback.onCustomViewHidden()
                    return
                }
                enterPageFullscreen(view, callback)
            }

            override fun onHideCustomView() {
                leavePageFullscreen(notifyWebView = false)
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                if (filePathCallback == null || fileChooserParams == null) return false
                return try {
                    fileChooserLauncher.launch(fileChooserParams.createIntent())
                    true
                } catch (_: Exception) {
                    this@MainActivity.filePathCallback = null
                    filePathCallback.onReceiveValue(null)
                    false
                }
            }
        }

        webView.setDownloadListener { url, userAgent, contentDisposition, mimetype, _ ->
            startDownload(url, userAgent, contentDisposition, mimetype)
        }
    }

    private fun setupListeners() {
        backButton.setOnClickListener { if (started && webView.canGoBack()) webView.goBack() }
        forwardButton.setOnClickListener { if (started && webView.canGoForward()) webView.goForward() }
        reloadButton.setOnClickListener { if (started) webView.reload() }
        fullscreenButton.setOnClickListener { toggleFullscreen() }
        autostartButton.setOnClickListener { toggleAutostart() }
        urlBar.setOnClickListener { if (started) showAddressDialog() }
        fullscreenHint.setOnClickListener {
            if (pageFullscreen) leavePageFullscreen(notifyWebView = true) else exitFullscreen()
        }

        val openFromInput = {
            val result = UrlNormalizer.normalize(startInput.text.toString())
            if (!result.ok) {
                startError.text = result.error
                startError.visibility = View.VISIBLE
                startInput.requestFocus()
            } else {
                openUrl(result.url!!)
            }
        }
        startOpenButton.setOnClickListener { openFromInput() }
        startInput.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                openFromInput()
                true
            } else {
                false
            }
        }
        startInput.doAfterTextChanged {
            if (startError.visibility == View.VISIBLE) startError.visibility = View.GONE
        }
    }

    private fun urlFromIntent(intent: Intent?): String? {
        if (intent?.action != Intent.ACTION_VIEW) return null
        val data = intent.data ?: return null
        val scheme = data.scheme?.lowercase(Locale.ROOT)
        if (scheme != "http" && scheme != "https") return null
        return UrlNormalizer.normalize(data.toString()).url
    }

    private fun openUrl(url: String) {
        started = true
        prefs.lastUrl = url
        startScreen.visibility = View.GONE
        webContainer.visibility = View.VISIBLE
        toolbarContainer.visibility = if (isFullscreen) View.GONE else View.VISIBLE
        updateAddress(url)
        hideKeyboard(startInput)
        updateNavButtons()
        webView.loadUrl(url)
    }

    private fun showStartScreen() {
        started = false
        toolbarContainer.visibility = View.GONE
        webContainer.visibility = View.GONE
        startScreen.visibility = View.VISIBLE
        startError.visibility = View.GONE
        resetAddress()
        startInput.setText(prefs.lastUrl ?: "")
        startInput.setSelection(startInput.text.length)
        startInput.requestFocus()
        updateNavButtons()
    }

    private fun updateAddress(url: String) {
        urlText.text = url
        urlText.setTextColor(ContextCompat.getColor(this, R.color.text_muted))
        urlIcon.imageTintList = ColorStateList.valueOf(ContextCompat.getColor(this, R.color.text_muted))
        urlBar.contentDescription = getString(R.string.address_title) + "：" + url
    }

    private fun resetAddress() {
        urlText.setText(R.string.url_empty)
        urlText.setTextColor(ContextCompat.getColor(this, R.color.text_faint))
        urlIcon.imageTintList = ColorStateList.valueOf(ContextCompat.getColor(this, R.color.text_faint))
        urlBar.contentDescription = getString(R.string.address_title)
    }

    private fun updateNavButtons() {
        val canBack = started && webView.canGoBack()
        val canForward = started && webView.canGoForward()
        backButton.isEnabled = canBack
        forwardButton.isEnabled = canForward
        backButton.alpha = if (canBack) 1f else 0.35f
        forwardButton.alpha = if (canForward) 1f else 0.35f
        reloadButton.isEnabled = started
        reloadButton.alpha = if (started) 1f else 0.35f
    }

    private fun showAddressDialog() {
        val view = layoutInflater.inflate(R.layout.dialog_address, null)
        val edit = view.findViewById<EditText>(R.id.addressInput)
        val error = view.findViewById<TextView>(R.id.addressError)
        val current = webView.url?.takeIf { it.startsWith("http", ignoreCase = true) }
            ?: prefs.lastUrl
            ?: ""
        edit.setText(current)
        edit.setSelection(edit.text.length)

        val dialog = AlertDialog.Builder(this)
            .setTitle(R.string.address_title)
            .setView(view)
            .setNegativeButton(R.string.address_cancel, null)
            .setPositiveButton(R.string.address_go, null)
            .create()
        dialog.setOnShowListener {
            edit.requestFocus()
            dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE)
            edit.doAfterTextChanged {
                if (error.visibility == View.VISIBLE) error.visibility = View.GONE
            }
            val submit = View.OnClickListener {
                val result = UrlNormalizer.normalize(edit.text.toString())
                if (!result.ok) {
                    error.text = result.error
                    error.visibility = View.VISIBLE
                    edit.requestFocus()
                } else {
                    dialog.dismiss()
                    openUrl(result.url!!)
                }
            }
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(submit)
            edit.setOnEditorActionListener { _, actionId, _ ->
                if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                    submit.onClick(edit)
                    true
                } else {
                    false
                }
            }
        }
        dialog.show()
    }

    private fun openExternal(uri: Uri) {
        try {
            val intent = if (uri.scheme.equals("intent", ignoreCase = true)) {
                Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME).apply {
                    addCategory(Intent.CATEGORY_BROWSABLE)
                    component = null
                }
            } else {
                Intent(Intent.ACTION_VIEW, uri)
            }
            startActivity(intent)
        } catch (_: Exception) {
            Toast.makeText(
                this,
                getString(R.string.external_open_failed, uri.scheme ?: uri.toString()),
                Toast.LENGTH_SHORT,
            ).show()
        }
    }

    private fun startDownload(
        url: String,
        userAgent: String,
        contentDisposition: String?,
        mimetype: String?,
    ) {
        try {
            val fileName = URLUtil.guessFileName(url, contentDisposition, mimetype)
            val request = DownloadManager.Request(Uri.parse(url))
            request.setMimeType(mimetype)
            request.addRequestHeader("User-Agent", userAgent)
            val cookie = CookieManager.getInstance().getCookie(url)
            if (!cookie.isNullOrEmpty()) request.addRequestHeader("Cookie", cookie)
            request.setTitle(fileName)
            request.setNotificationVisibility(
                DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED,
            )
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
            } else {
                request.setDestinationInExternalFilesDir(
                    this,
                    Environment.DIRECTORY_DOWNLOADS,
                    fileName,
                )
            }
            val manager = getSystemService(DOWNLOAD_SERVICE) as DownloadManager
            manager.enqueue(request)
            Toast.makeText(
                this,
                getString(R.string.download_started, fileName),
                Toast.LENGTH_SHORT,
            ).show()
        } catch (e: Exception) {
            Toast.makeText(
                this,
                getString(R.string.download_failed, e.message ?: ""),
                Toast.LENGTH_SHORT,
            ).show()
        }
    }

    // Fullscreen ------------------------------------------------------------

    private fun toggleFullscreen() {
        if (pageFullscreen) return
        if (isFullscreen) exitFullscreen() else enterFullscreen(showHint = true)
    }

    private fun enterFullscreen(showHint: Boolean) {
        if (isFullscreen) return
        isFullscreen = true
        toolbarContainer.visibility = View.GONE
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
        setLightSystemBars(false)
        fullscreenButton.setImageResource(R.drawable.ic_fullscreen_exit)
        fullscreenButton.contentDescription = getString(R.string.fullscreen_exit)
        ViewCompat.requestApplyInsets(root)
        if (showHint) showHint(HINT_ENTER_MS) else hideHint()
    }

    private fun exitFullscreen() {
        if (!isFullscreen) return
        isFullscreen = false
        fullscreenFromPage = false
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.show(WindowInsetsCompat.Type.systemBars())
        setLightSystemBars(true)
        fullscreenButton.setImageResource(R.drawable.ic_fullscreen)
        fullscreenButton.contentDescription = getString(R.string.fullscreen)
        toolbarContainer.visibility = if (started) View.VISIBLE else View.GONE
        hideHint()
        ViewCompat.requestApplyInsets(root)
    }

    private fun enterPageFullscreen(view: View, callback: WebChromeClient.CustomViewCallback) {
        customView = view
        customViewCallback = callback
        pageFullscreen = true
        customViewContainer.removeAllViews()
        (view.parent as? ViewGroup)?.removeView(view)
        customViewContainer.addView(
            view,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ),
        )
        customViewContainer.visibility = View.VISIBLE
        if (!isFullscreen) {
            fullscreenFromPage = true
            enterFullscreen(showHint = true)
        } else {
            toolbarContainer.visibility = View.GONE
        }
    }

    private fun leavePageFullscreen(notifyWebView: Boolean) {
        if (customView == null) return
        val callback = customViewCallback
        customView = null
        customViewCallback = null
        pageFullscreen = false
        customViewContainer.removeAllViews()
        customViewContainer.visibility = View.GONE
        if (notifyWebView) callback?.onCustomViewHidden()
        if (fullscreenFromPage && isFullscreen) {
            fullscreenFromPage = false
            exitFullscreen()
        } else if (isFullscreen) {
            toolbarContainer.visibility = View.GONE
        } else {
            toolbarContainer.visibility = if (started) View.VISIBLE else View.GONE
        }
    }

    // Fullscreen hint -------------------------------------------------------

    private fun showHint(durationMs: Long) {
        if (!isFullscreen) return
        hintArmed = false
        fullscreenHint.visibility = View.VISIBLE
        hintHideRunnable?.let { handler.removeCallbacks(it) }
        val runnable = Runnable {
            fullscreenHint.visibility = View.GONE
            hintArmed = isFullscreen
        }
        hintHideRunnable = runnable
        handler.postDelayed(runnable, durationMs)
    }

    private fun hideHint() {
        hintHideRunnable?.let { handler.removeCallbacks(it) }
        hintHideRunnable = null
        fullscreenHint.visibility = View.GONE
        hintArmed = false
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (isFullscreen && ev.actionMasked == MotionEvent.ACTION_DOWN &&
            fullscreenHint.visibility != View.VISIBLE
        ) {
            val edge = 32f * resources.displayMetrics.density
            if (ev.y < edge) {
                showHint(HINT_REVEAL_MS)
            }
        }
        return super.dispatchTouchEvent(ev)
    }

    // Autostart -------------------------------------------------------------

    private fun updateAutostartButton() {
        val enabled = prefs.autostartEnabled
        val tint = ContextCompat.getColor(this, if (enabled) R.color.green else R.color.text_muted)
        autostartButton.imageTintList = ColorStateList.valueOf(tint)
        autostartButton.background = ContextCompat.getDrawable(
            this,
            if (enabled) R.drawable.bg_tool_active else R.drawable.bg_tool_button,
        )
        autostartButton.contentDescription = getString(
            if (enabled) R.string.autostart_on else R.string.autostart_off,
        )
    }

    private fun toggleAutostart() {
        val enable = !prefs.autostartEnabled
        Autostart.setEnabled(this, enable)
        updateAutostartButton()
        Toast.makeText(
            this,
            getString(if (enable) R.string.autostart_enabled_toast else R.string.autostart_disabled_toast),
            Toast.LENGTH_SHORT,
        ).show()
        if (!enable) return

        val needsOverlay = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            !Settings.canDrawOverlays(this)
        if (!needsOverlay) return

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(
                arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                REQ_POST_NOTIFICATIONS,
            )
        }
        AlertDialog.Builder(this)
            .setTitle(R.string.autostart_dialog_title)
            .setMessage(R.string.autostart_dialog_message)
            .setPositiveButton(R.string.autostart_dialog_settings) { _, _ ->
                try {
                    startActivity(
                        Intent(
                            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                            Uri.parse("package:$packageName"),
                        ),
                    )
                } catch (_: Exception) {
                    Toast.makeText(
                        this,
                        R.string.autostart_dialog_later,
                        Toast.LENGTH_SHORT,
                    ).show()
                }
            }
            .setNegativeButton(R.string.autostart_dialog_later, null)
            .show()
    }

    // Keyboard --------------------------------------------------------------

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_F11) {
            toggleFullscreen()
            return true
        }
        if (keyCode == KeyEvent.KEYCODE_ESCAPE) {
            if (pageFullscreen) {
                leavePageFullscreen(notifyWebView = true)
                return true
            }
            if (isFullscreen) {
                exitFullscreen()
                return true
            }
        }
        if (event.isCtrlPressed) {
            when (keyCode) {
                KeyEvent.KEYCODE_L -> if (started) {
                    showAddressDialog()
                    return true
                }
                KeyEvent.KEYCODE_R -> if (started) {
                    webView.reload()
                    return true
                }
                KeyEvent.KEYCODE_EQUALS, KeyEvent.KEYCODE_PLUS, KeyEvent.KEYCODE_NUMPAD_ADD -> if (started) {
                    webView.zoomIn()
                    return true
                }
                KeyEvent.KEYCODE_MINUS, KeyEvent.KEYCODE_NUMPAD_SUBTRACT -> if (started) {
                    webView.zoomOut()
                    return true
                }
            }
        }
        if (event.isAltPressed) {
            when (keyCode) {
                KeyEvent.KEYCODE_DPAD_LEFT -> if (started && webView.canGoBack()) {
                    webView.goBack()
                    return true
                }
                KeyEvent.KEYCODE_DPAD_RIGHT -> if (started && webView.canGoForward()) {
                    webView.goForward()
                    return true
                }
            }
        }
        return super.onKeyDown(keyCode, event)
    }

    // Lifecycle -------------------------------------------------------------

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && isFullscreen) {
            val controller = WindowInsetsControllerCompat(window, window.decorView)
            controller.hide(WindowInsetsCompat.Type.systemBars())
        }
    }

    override fun onDestroy() {
        hintHideRunnable?.let { handler.removeCallbacks(it) }
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        customViewContainer.removeAllViews()
        customView = null
        customViewCallback = null
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.destroy()
        super.onDestroy()
    }

    private fun hideKeyboard(view: View) {
        val imm = getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager
        imm.hideSoftInputFromWindow(view.windowToken, 0)
    }

    companion object {
        const val EXTRA_FULLSCREEN = "fullscreen"
        const val EXTRA_AUTOSTART = "autostart"
        private const val KEY_CURRENT_URL = "current_url"
        private const val KEY_FULLSCREEN = "is_fullscreen"
        private const val REQ_POST_NOTIFICATIONS = 100
        private const val HINT_ENTER_MS = 3000L
        private const val HINT_REVEAL_MS = 2500L
        private val INTERNAL_SCHEMES = setOf(
            "http", "https", "about", "file", "data", "blob", "javascript",
        )
    }
}
