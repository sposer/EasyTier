package com.kkrainbow.easytier

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.*
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

class MainActivity : TauriActivity() {
    private var pendingCamera: PermissionRequest? = null
    private val requestCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val request = pendingCamera ?: return@registerForActivityResult
        pendingCamera = null
        if (granted) request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) else request.deny()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                moveTaskToBack(true)
            }
        })
        initService()
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        // Wry installs its own client after this hook. Keep its file picker, dialogs and title callbacks.
        webView.post {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.GET_WEB_CHROME_CLIENT)) return@post
            val wry = WebViewCompat.getWebChromeClient(webView) ?: return@post
            webView.webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) {
                    val video = PermissionRequest.RESOURCE_VIDEO_CAPTURE
                    val origin = request.origin
                    val local = origin.host == "tauri.localhost" && origin.scheme in listOf("http", "https")
                    val dev = BuildConfig.DEBUG && origin.port == 1420 && origin.host == webView.url?.let { Uri.parse(it).host }
                    when {
                        video !in request.resources -> wry.onPermissionRequest(request)
                        (!local && !dev) || pendingCamera != null -> request.deny()
                        checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED ->
                            request.grant(arrayOf(video))
                        else -> {
                            pendingCamera = request
                            requestCamera.launch(Manifest.permission.CAMERA)
                        }
                    }
                }

                override fun onPermissionRequestCanceled(request: PermissionRequest) {
                    if (pendingCamera === request) pendingCamera = null
                    else wry.onPermissionRequestCanceled(request)
                }

                override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams) =
                    wry.onShowFileChooser(view, callback, params)
                override fun onReceivedTitle(view: WebView, title: String) = wry.onReceivedTitle(view, title)
                override fun onConsoleMessage(message: ConsoleMessage) = wry.onConsoleMessage(message)
                override fun onShowCustomView(view: View, callback: CustomViewCallback) = wry.onShowCustomView(view, callback)
                override fun onHideCustomView() = wry.onHideCustomView()
                override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) =
                    wry.onGeolocationPermissionsShowPrompt(origin, callback)
                override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult) =
                    wry.onJsAlert(view, url, message, result)
                override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult) =
                    wry.onJsConfirm(view, url, message, result)
                override fun onJsPrompt(view: WebView, url: String, message: String, value: String?, result: JsPromptResult) =
                    wry.onJsPrompt(view, url, message, value, result)
            }
        }
    }

    private fun initService() {
        val serviceIntent = Intent(this, MainForegroundService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(serviceIntent)
        } else {
            startService(serviceIntent)
        }
    }
}
