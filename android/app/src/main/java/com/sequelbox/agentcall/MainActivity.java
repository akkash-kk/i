package com.sequelbox.agentcall;
import android.Manifest;
import android.app.Activity;
import android.content.*;
import android.net.Uri;
import android.os.*;
import android.provider.Settings;
import android.webkit.*;

public class MainActivity extends Activity {
  private static final String URL = "http://localhost:8787";
  private ValueCallback<Uri[]> picker;

  @Override protected void onCreate(Bundle b) {
    super.onCreate(b);
    requestPermissions(Build.VERSION.SDK_INT >= 33
        ? new String[]{Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS}
        : new String[]{Manifest.permission.RECORD_AUDIO}, 1);
    startForegroundService(new Intent(this, NodeService.class));
    if (!getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName()))
      startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));

    WebView web = new WebView(this);
    web.setFitsSystemWindows(true);
    web.getSettings().setJavaScriptEnabled(true);
    web.getSettings().setDomStorageEnabled(true);
    web.getSettings().setMediaPlaybackRequiresUserGesture(false);
    web.setWebViewClient(new WebViewClient() {
      @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
        if (!r.isForMainFrame()) return;
        v.loadDataWithBaseURL(null, "<meta name=viewport content='width=device-width'><h3>Starting AgentCall…</h3>"
            + "<p>If this stays for more than 30 seconds, send a screenshot.</p><pre style='white-space:pre-wrap'>"
            + android.text.TextUtils.htmlEncode(log()) + "</pre>", "text/html", "utf-8", null);
        v.postDelayed(() -> v.loadUrl(URL), 3000);
      }
    });
    web.setWebChromeClient(new WebChromeClient() {
      @Override public void onPermissionRequest(PermissionRequest r) { r.grant(r.getResources()); }
      @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
        picker = cb; startActivityForResult(p.createIntent(), 2); return true;
      }
    });
    setContentView(web);
    web.loadUrl(URL);
  }

  private String log() {
    try {
      byte[] b = java.nio.file.Files.readAllBytes(new java.io.File(getFilesDir(), "app/node.log").toPath());
      int from = Math.max(0, b.length - 4000);
      return new String(b, from, b.length - from, "UTF-8");
    } catch (java.io.IOException e) { return "The server has not written anything yet."; }
  }

  @Override protected void onActivityResult(int req, int res, Intent d) {
    if (req == 2 && picker != null) { picker.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, d)); picker = null; }
  }
}
