package io.github.CyberTimon.RapidRAW

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  // R20-主题统一：与 Crystal 移动域页面底色 --cx-page (#0b0b09) 一致，
  // 消除状态栏/WebView 衬底 (#181818) 与编辑域之间的极淡色差带。
  private val safeMarginBackgroundColor = Color.rgb(11, 11, 9)
  private var webView: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // 系统分享 /「打开方式」冷启动：暂存 intent 中的图片 URI，供 Rust 侧
    // take_android_pending_share_uris 轮询消费（onWebViewCreate 早于 React
    // 挂载，推送不可靠，统一走暂存+轮询）。
    stashIntentUris(intent)

    val rootView: View = findViewById(android.R.id.content)
    rootView.setBackgroundColor(safeMarginBackgroundColor)

    ViewCompat.setOnApplyWindowInsetsListener(rootView) { view, insets ->
      val systemBars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      val bottomPadding = if (insets.isVisible(WindowInsetsCompat.Type.ime())) {
        ime.bottom
      } else {
        systemBars.bottom
      }

      view.setPadding(
        systemBars.left,
        systemBars.top,
        systemBars.right,
        bottomPadding
      )

      insets
    }

    ViewCompat.requestApplyInsets(rootView)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    // singleTask 复用实例：应用运行中从相册/文件管理器分享进入。
    stashIntentUris(intent)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = webView

    webView.setBackgroundColor(safeMarginBackgroundColor)
    webView.fitsSystemWindows = true

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        this@MainActivity.webView?.evaluateJavascript("window.__handleAndroidBack()", null)
      }
    })
  }

  private fun stashIntentUris(intent: Intent?) {
    val uris = collectIntentUris(intent) ?: return
    Companion.pendingShareUris = uris
  }

  private fun collectIntentUris(intent: Intent?): String? {
    if (intent == null) return null
    return when (intent.action) {
      Intent.ACTION_SEND ->
        @Suppress("DEPRECATION")
        (intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))?.toString()
      Intent.ACTION_SEND_MULTIPLE ->
        @Suppress("DEPRECATION")
        (intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM))
          ?.joinToString("\n") { it.toString() }
      Intent.ACTION_VIEW -> intent.data?.toString()
      else -> null
    }
  }

  companion object {
    /** 暂存待导入的分享 URI（\n 分隔）；Rust 侧读取即清空。 */
    @JvmStatic
    private var pendingShareUris: String? = null

    @JvmStatic
    fun takePendingShareUris(): String? {
      val value = pendingShareUris
      pendingShareUris = null
      return value
    }
  }
}
